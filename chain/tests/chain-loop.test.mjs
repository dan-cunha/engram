// engram chain tests — the generation loop. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync, rmSync, realpathSync, mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { repeatedNext } from "../lib/chain-torch.mjs";
import { costSoFar, readDriverEvents } from "../lib/chain-log.mjs";
import { runState, generationState } from "../lib/chain-runs.mjs";
import { fileURLToPath } from "node:url";
import { runChain, answerBlocked, discardStaleLock } from "../lib/chain-supervisor.mjs";
import { listStashes, listAllStashes } from "../../torch/lib/stash.mjs";
import { world, done, startRun, result, say, heredoc, call, argsOf, promptOf, calls, harness, BIN } from "./chain-helpers.mjs";

test("loop: max_gens stops the driver after that many generations and stashes the newest torch", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_gens: 2 } });
  for (const k of [1, 2, 3]) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), `# g\n\n## Next   step ${k + 1}\n## Moved  k${k}`), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, { ...h.opts, cut: 5000 }), { outcome: "capped", generations: 2 });
  assert.equal(calls(w), 2);
  assert.ok(h.tells.some((m) => /capped: 2 generations ran without DONE/.test(m)));
  assert.ok(listStashes(w.proj).some((s) => s.name.startsWith("chain-capped") && /step 3/.test(s.body)));
  done(w);
});

test("loop: torch hands off, DONE ends it, next prompt carries the previous torch, final torch is stashed", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   second step\n"), out: [say("worked"), result(0.5)] });
  call(w, 2, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.25)] });
  const h = harness();
  const r = await runChain(runDir, { ...h.opts, cut: 5000 });
  assert.deepEqual(r, { outcome: "done", generations: 2 });
  assert.equal(calls(w), 2);
  assert.match(promptOf(w, 1), /^\/goal Done when: the thing exists\.\nOr this generation is done when: a torch has been written to .*gen-1\.torch\.md/);
  assert.match(promptOf(w, 1), /## Next {3}step one/);
  assert.match(promptOf(w, 2), /gen-2\.torch\.md/);
  assert.match(promptOf(w, 2), /second step/);
  assert.equal(realpathSync(readFileSync(join(w.fake, "cwd-1"), "utf8").trim()), realpathSync(w.proj));
  assert.equal(readFileSync(join(w.fake, "env-1"), "utf8").includes("CLAUDE_CODE_RETRY_WATCHDOG=1"), true);
  assert.ok(readFileSync(join(w.fake, "env-1"), "utf8").split("\n").includes(`ENGRAM_CHAIN_RUN=${runDir}`));
  const hook = JSON.parse(argsOf(w, 1)[argsOf(w, 1).indexOf("--settings") + 1]).hooks.Stop[0].hooks[0].command;
  assert.ok(hook.endsWith(`"${runDir}" 1 5000`));
  assert.match(readFileSync(join(runDir, "gen-1.jsonl"), "utf8"), /"worked"/);
  assert.equal(costSoFar(runDir), 0.75);
  assert.equal(listStashes(w.proj).length, 1);
  assert.match(listStashes(w.proj)[0].title, /^chain done: the thing exists/);
  assert.match(readFileSync(listStashes(w.proj)[0].abs, "utf8"), /## Next   none — chain done at generation 2, Done-when unchecked, declared done by the generation \(no --check\)/);
  assert.equal(listStashes(w.proj)[0].kind, "chain-done");
  assert.equal(listStashes(w.proj)[0].run, `${basename(dirname(runDir))}/${basename(runDir)}`);
  assert.equal(listAllStashes().find((x) => x.abs === listStashes(w.proj)[0].abs).run, listStashes(w.proj)[0].run);
  assert.match(h.tells.at(-1), /done after 2 generations, \$0\.75/);
  done(w);
});

test("DONE with a check that passes finishes; one that fails goes to the next generation with its output", async () => {
  const w = world();
  const marker = join(w.base, "marker");
  const runDir = startRun(w, { check: `test -f '${marker}' || { echo 'boom: marker missing'; exit 3; }` });
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  call(w, 2, { sh: `touch '${marker}' '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const h = harness();
  const r = await runChain(runDir, h.opts);
  assert.deepEqual(r, { outcome: "done", generations: 2 });
  assert.doesNotMatch(promptOf(w, 1), /completion check/);
  assert.match(promptOf(w, 2), /completion check exited 3[^]*boom: marker missing[^]*## Next {3}step one/);
  assert.ok(h.logs.some((l) => /check exited 3/.test(l)));
  assert.match(promptOf(w, 2), /gen-2\.torch\.md/);
  assert.match(readFileSync(listStashes(w.proj)[0].abs, "utf8"), /chain done at generation 2, Done-when check passed;/);
  done(w);
});

const BLOCKED_TORCH = "# g\n\n## Next   BLOCKED: which branch?\n## Where  /proj";

test("a first BLOCKED torch launches a triage generation instead of stopping", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH), out: [result(0.2)] });
  call(w, 2, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.2)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 2 });
  assert.doesNotMatch(promptOf(w, 1), /Triage generation/);
  assert.match(promptOf(w, 2), /Triage generation: the torch's Next is an unanswered BLOCKED question\. First check whether any Done-when work can go ahead without the answer\./);
  assert.match(promptOf(w, 2), /## Open questions \(not blocking\)/);
  assert.ok(h.logs.some((l) => /generation 2 is a triage generation for gen-1's block/.test(l)));
  assert.ok(existsSync(join(runDir, "gen-2.triage")));
  assert.equal(h.tells.some((m) => /blocked/.test(m)), false);
  assert.equal(listStashes(w.proj).some((s) => /^chain blocked/.test(s.title)), false);
  done(w);
});

test("a triage generation that parks the question and hands off a normal torch keeps the run going", async () => {
  const w = world();
  const runDir = startRun(w);
  const parked = "# g\n\n## Next   build the parser\n## Moved  parser clause\n## Open questions (not blocking)\n- which branch?";
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH), out: [result(0.1)] });
  call(w, 2, { sh: heredoc(join(runDir, "gen-2.torch.md"), parked), out: [result(0.1)] });
  call(w, 3, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 3 });
  assert.match(promptOf(w, 2), /Triage generation/);
  assert.doesNotMatch(promptOf(w, 3), /Triage generation/);
  assert.match(promptOf(w, 3), /Open questions \(not blocking\)\n- which branch\?/);
  done(w);
});

test("DONE puts pending.md's lines in the stash body and a count in the tell", async () => {
  const w = world();
  const runDir = startRun(w);
  const pending = "- which branch?\n- rename the flag?\n";
  call(w, 1, { sh: `mkdir -p '${join(runDir, "notes")}'\nprintf '%s' '${pending}' > '${join(runDir, "notes", "pending.md")}'\ntouch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 1 });
  const body = readFileSync(listStashes(w.proj)[0].abs, "utf8");
  assert.match(body, /## Pending \(needs the user\)\n- which branch\?\n- rename the flag\?/);
  assert.match(h.tells.at(-1), /done after 1 generations, \$0\.10 spent, Done-when unchecked — 2 pending$/);
  done(w);
});

test("the pending heading names the configured user", async () => {
  const w = world();
  const runDir = startRun(w);
  mkdirSync(join(w.proj, ".engram"), { recursive: true });
  writeFileSync(join(w.proj, ".engram", "config.json"), JSON.stringify({ autofire: { user_name: "Alex" } }));
  call(w, 1, { sh: `mkdir -p '${join(runDir, "notes")}'\nprintf '%s' '- which branch?\n' > '${join(runDir, "notes", "pending.md")}'\ntouch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  await runChain(runDir, harness().opts);
  assert.match(readFileSync(listStashes(w.proj)[0].abs, "utf8"), /## Pending \(needs Alex\)\n- which branch\?/);
  done(w);
});

test("a chain stash keeps a torch longer than the stash size cap, as the run left it", async () => {
  const w = world();
  const runDir = startRun(w);
  const pending = `- ${"which branch? ".repeat(400)}\n`;
  call(w, 1, { sh: `mkdir -p '${join(runDir, "notes")}'\nprintf '%s' '${pending}' > '${join(runDir, "notes", "pending.md")}'\ntouch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  await runChain(runDir, harness().opts);
  const [stash] = listStashes(w.proj);
  assert.ok(stash.body.length > 3500, `stash body is ${stash.body.length} chars`);
  assert.equal(stash.kind, "chain-done");
  done(w);
});

test("DONE without pending.md leaves the stash and the tell as they were", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const h = harness();
  await runChain(runDir, h.opts);
  assert.doesNotMatch(readFileSync(listStashes(w.proj)[0].abs, "utf8"), /Pending/);
  assert.doesNotMatch(h.tells.at(-1), /pending/);
  done(w);
});

test("a chain-stopping BLOCKED puts pending.md's lines in the stash and a count in the tell", async () => {
  const w = world();
  const runDir = startRun(w);
  const writePending = `mkdir -p '${join(runDir, "notes")}'\nprintf '%s' '- which env?\n' > '${join(runDir, "notes", "pending.md")}'\n`;
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH), out: [result(0.2)] });
  call(w, 2, { sh: writePending + heredoc(join(runDir, "gen-2.torch.md"), BLOCKED_TORCH), out: [result(0.2)] });
  const h = harness();
  assert.equal((await runChain(runDir, h.opts)).outcome, "blocked");
  assert.match(readFileSync(listStashes(w.proj)[0].abs, "utf8"), /## Pending \(needs the user\)\n- which env\?/);
  assert.match(h.tells.at(-1), /blocked at generation 2: .* — 1 pending$/);
  done(w);
});

test("a run started as engram chain says engram chain answer in its tell and driver log", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH), out: [result(0.2)] });
  call(w, 2, { sh: heredoc(join(runDir, "gen-2.torch.md"), BLOCKED_TORCH), out: [result(0.2)] });
  const h = harness();
  assert.equal((await runChain(runDir, { ...h.opts, prog: "engram chain" })).outcome, "blocked");
  assert.match(h.tells.at(-1), /^engram chain blocked at generation 2: engram chain answer "<text>"/);
  assert.match(h.logs.at(-1), /waiting for engram chain answer$/);
  done(w);
});

test("a triage generation that is BLOCKED again stops the run: stash, tell, refuse until answered, then resume with the answer", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH), out: [result(0.2)] });
  call(w, 2, { sh: heredoc(join(runDir, "gen-2.torch.md"), BLOCKED_TORCH), out: [result(0.2)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "blocked", generations: 2 });
  assert.equal(calls(w), 2);
  assert.match(listStashes(w.proj)[0].title, /^chain blocked: /);
  assert.equal(listStashes(w.proj)[0].run, `${basename(dirname(runDir))}/${basename(runDir)}`);
  assert.match(h.tells.at(-1), /blocked at generation 2/);
  assert.match(h.logs.at(-1), /generation 2 BLOCKED; torch stashed/);

  const again = harness();
  assert.equal((await runChain(runDir, again.opts)).outcome, "refused");
  assert.match(again.logs.at(-1), /BLOCKED and unanswered/);

  answerBlocked(runDir, "use main");
  call(w, 3, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.2)] });
  const resumed = harness();
  assert.deepEqual(await runChain(runDir, resumed.opts), { outcome: "done", generations: 3 });
  assert.match(promptOf(w, 3), /BLOCKED: which branch\?\nAnswer: use main/);
  assert.doesNotMatch(promptOf(w, 3), /Triage generation/);
  done(w);
});

async function blockedWithPending(w, runDir, items) {
  const writePending = `mkdir -p '${join(runDir, "notes")}'\nprintf '%s' '${items}' > '${join(runDir, "notes", "pending.md")}'\n`;
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH), out: [result(0.2)] });
  call(w, 2, { sh: writePending + heredoc(join(runDir, "gen-2.torch.md"), BLOCKED_TORCH), out: [result(0.2)] });
  assert.equal((await runChain(runDir, harness().opts)).outcome, "blocked");
}

test("answering a block removes only its own entry from pending.md: a resumed run that reaches DONE without rewriting it reports the other open items", async () => {
  const w = world();
  const runDir = startRun(w);
  await blockedWithPending(w, runDir, "# Pending\n- Which branch?\n- rename the flag?\n");
  answerBlocked(runDir, "use main");
  call(w, 3, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.2)] });
  const resumed = harness();
  assert.equal((await runChain(runDir, resumed.opts)).outcome, "done");
  const body = readFileSync(listStashes(w.proj).find((s) => /^chain done/.test(s.title)).abs, "utf8");
  assert.match(body, /## Pending \(needs the user\)\n- rename the flag\?\n$/);
  assert.doesNotMatch(body, /which branch/i);
  assert.match(resumed.tells.at(-1), /done after 3 generations, \$0\.60 spent, Done-when unchecked — 1 pending$/);
  done(w);
});

test("answering the only pending entry leaves nothing pending once the run resumes to DONE", async () => {
  const w = world();
  const runDir = startRun(w);
  await blockedWithPending(w, runDir, "- which branch?\n");
  answerBlocked(runDir, "use main");
  assert.equal(existsSync(join(runDir, "notes", "pending.md")), false);
  call(w, 3, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.2)] });
  const resumed = harness();
  assert.equal((await runChain(runDir, resumed.opts)).outcome, "done");
  assert.doesNotMatch(readFileSync(listStashes(w.proj).find((s) => /^chain done/.test(s.title)).abs, "utf8"), /Pending/);
  assert.doesNotMatch(resumed.tells.at(-1), /pending/);
  done(w);
});

test("answering a block leaves pending.md alone when no entry is the answered question", async () => {
  const w = world();
  const runDir = startRun(w);
  await blockedWithPending(w, runDir, "- which env?\n");
  answerBlocked(runDir, "use main");
  assert.equal(readFileSync(join(runDir, "notes", "pending.md"), "utf8"), "- which env?\n");
  done(w);
});

test("a triage generation that leaves no torch is not repeated: the next generation gets no triage block and a BLOCKED from it stops the run", async () => {
  const w = world();
  const runDir = startRun(w, { check: "false" });
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH), out: [result(0.1)] });
  call(w, 2, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  call(w, 3, { sh: heredoc(join(runDir, "gen-3.torch.md"), BLOCKED_TORCH), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "blocked", generations: 3 });
  assert.match(promptOf(w, 2), /Triage generation/);
  assert.doesNotMatch(promptOf(w, 3), /Triage generation/);
  assert.equal(calls(w), 3);
  assert.equal(h.logs.filter((l) => /is a triage generation/.test(l)).length, 1);
  assert.match(h.tells.at(-1), /blocked at generation 3/);
  done(w);
});

test("a stash-seeded BLOCKED opener gets one triage generation, and a BLOCKED from it stops the run", async () => {
  const w = world();
  const runDir = startRun(w, { torch: BLOCKED_TORCH });
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "blocked", generations: 1 });
  assert.match(promptOf(w, 1), /Triage generation/);
  assert.equal(calls(w), 1);
  done(w);
});

test("a driver restarted after the first BLOCKED torch runs the triage generation instead of refusing", async () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH + "\n");
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 2 });
  assert.match(promptOf(w, 1), /Triage generation/);
  done(w);
});

test("no hand-off: the same torch is retried with growing waits, then the chain gives up and notifies", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { retries_per_gen: 3 } });
  const h = harness();
  const r = await runChain(runDir, h.opts);
  assert.deepEqual(r, { outcome: "gave-up", generations: 1 });
  assert.equal(calls(w), 4);
  assert.equal(promptOf(w, 1), promptOf(w, 4));
  const waits = h.waits.filter((ms) => ms >= 1000);
  assert.deepEqual([...new Set(waits)], [1000]);
  assert.equal(waits.length, 30 + 120 + 480);
  assert.match(h.tells.at(-1), /gave up at generation 1 after 4 attempts/);
  done(w);
});

test("an over-cap torch hands off and the next generation's prompt names the torch file", async () => {
  const w = world();
  const runDir = startRun(w);
  const bigTorch = join(runDir, "gen-1.torch.md");
  call(w, 1, { sh: `head -c 4200 /dev/zero | tr '\\0' x > '${bigTorch}'` });
  call(w, 2, { sh: `touch '${join(runDir, "DONE")}'` });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 2 });
  assert.equal(calls(w), 2);
  assert.ok(existsSync(bigTorch));
  assert.ok(h.logs.some((l) => /generation 1 exit 0; torch \(over cap, by path\)/.test(l)));
  assert.ok(promptOf(w, 2).includes(`Your torch is the file ${bigTorch}.`));
  assert.ok(promptOf(w, 2).length < 4100);
  done(w);
});

test("an over-cap opener torch starts the run and the first prompt names its file", async () => {
  const w = world();
  const runDir = startRun(w, { torch: "x".repeat(4200) });
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'` });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 1 });
  assert.ok(promptOf(w, 1).includes(`Your torch is the file ${join(runDir, "gen-0.torch.md")}.`));
  done(w);
});

test("pre-flight refuses a running exclusive process, a low disk, STOP, and a logged-out claude, and launches nothing", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { exclusive_processes: ["sim-a"] } });
  writeFileSync(join(w.fake, "pgrep-hit"), "sim-a");
  let h = harness();
  assert.equal((await runChain(runDir, h.opts)).outcome, "refused");
  assert.match(h.logs.at(-1), /exclusive process already running \(sim-a:4242\)/);
  rmSync(join(w.fake, "pgrep-hit"));

  const lowDisk = startRun(w, { budgets: { free_disk_floor_gb: 1e9 } });
  h = harness();
  assert.equal((await runChain(lowDisk, h.opts)).outcome, "refused");
  assert.match(h.logs.at(-1), /free disk/);

  writeFileSync(join(runDir, "STOP"), "");
  h = harness();
  assert.equal((await runChain(runDir, h.opts)).outcome, "refused");
  assert.match(h.logs.at(-1), /STOP exists/);
  rmSync(join(runDir, "STOP"));

  writeFileSync(join(w.fake, "logged-out"), "");
  h = harness();
  assert.equal((await runChain(runDir, h.opts)).outcome, "refused");
  assert.match(h.logs.at(-1), /not logged in/);
  assert.equal(calls(w), 0);
  done(w);
});

test("a dirty git tree warns in the log and does not refuse", async () => {
  const w = world();
  rmSync(join(w.proj, ".git"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: w.proj });
  writeFileSync(join(w.proj, "untracked.txt"), "x");
  const runDir = startRun(w);
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'` });
  const h = harness();
  assert.equal((await runChain(runDir, h.opts)).outcome, "done");
  assert.ok(h.logs.some((l) => /warning: git tree .* is dirty/.test(l)));
  done(w);
});

test("a generation that writes DONE and a result but never exits is ended after the idle wait, and the chain finishes", async () => {
  const w = world();
  const runDir = startRun(w);
  process.env.ENGRAM_CHAIN_DONE_IDLE_MS = "300";
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'; echo '${JSON.stringify(result(0.5))}'; exec sleep 30` });
  const h = harness();
  const started = Date.now();
  try {
    assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 1 });
    assert.ok(Date.now() - started < 10_000);
    assert.ok(h.logs.some((l) => /generation 1 idle after a torch or DONE and a result, SIGTERM; done/.test(l)));
  } finally { delete process.env.ENGRAM_CHAIN_DONE_IDLE_MS; done(w); }
});

test("a generation that writes its torch and a result but never exits is ended after the idle wait, and the next generation launches", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_gens: 2 } });
  process.env.ENGRAM_CHAIN_DONE_IDLE_MS = "300";
  call(w, 1, { sh: `${heredoc(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   second step")}\necho '${JSON.stringify(result(0.5))}'; exec sleep 30` });
  call(w, 2, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.25)] });
  const h = harness();
  const started = Date.now();
  try {
    assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 2 });
    assert.ok(Date.now() - started < 10_000);
    assert.equal(calls(w), 2);
    assert.ok(h.logs.some((l) => /generation 1 idle after a torch or DONE and a result, SIGTERM; torch/.test(l)));
  } finally { delete process.env.ENGRAM_CHAIN_DONE_IDLE_MS; done(w); }
});

test("trailing system events after the result do not stop an idle torch-writing generation from being ended", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_gens: 2 } });
  process.env.ENGRAM_CHAIN_DONE_IDLE_MS = "300";
  call(w, 1, { sh: `${heredoc(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   second step")}\necho '${JSON.stringify(result(0.5))}'; echo '{"type":"system","subtype":"task_updated"}'; echo '{"type":"system","subtype":"task_notification"}'; echo '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'; exec sleep 30` });
  call(w, 2, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.25)] });
  const h = harness();
  const started = Date.now();
  try {
    assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 2 });
    assert.ok(Date.now() - started < 10_000);
    assert.equal(calls(w), 2);
    assert.ok(h.logs.some((l) => /generation 1 idle after a torch or DONE and a result, SIGTERM; torch/.test(l)));
  } finally { delete process.env.ENGRAM_CHAIN_DONE_IDLE_MS; done(w); }
});

const torchWithNext = (next, moved = "none") => `# g\n\n## Next   ${next}\n## Moved  ${moved}`;

function repeatRun(torches) {
  const runDir = mkdtempSync(join(tmpdir(), "engram-repeat-"));
  for (const [n, body] of Object.entries(torches)) writeFileSync(join(runDir, `gen-${n}.torch.md`), body);
  return runDir;
}

test("a generation whose Next repeats the launch torch's Next with Moved none stops the chain: stash, tell, log, no further launch", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), torchWithNext("fix the parser")), out: [result(0.1)] });
  call(w, 2, { sh: heredoc(join(runDir, "gen-2.torch.md"), torchWithNext("fix the parser")), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "next-repeated", generations: 2 });
  assert.equal(calls(w), 2);
  assert.match(h.tells.at(-1), /stopped at generation 2: Next repeated gen-1's with nothing moved: "fix the parser" \(.*\)/);
  assert.ok(h.tells.at(-1).includes(runDir));
  assert.match(h.logs.at(-1), /^generation 2 Next repeated gen-1's Next with Moved none, "fix the parser"; torch stashed, chain stopped/);
  assert.match(listStashes(w.proj)[0].title, /^chain next repeated: /);
  assert.equal(existsSync(join(runDir, "driver.log")), false);
  assert.equal(runState(runDir), "stopped");
  assert.equal(generationState(runDir, 2, { latest: 2, childAlive: false }), "stopped");
  assert.equal(generationState(runDir, 1, { latest: 2, childAlive: false }), "handed-off");
  done(w);
});

test("a Moved that starts with none and goes on to explain still counts as Moved none", () => {
  const runDir = repeatRun({ 1: torchWithNext("fix the parser") });
  assert.deepEqual(repeatedNext(runDir, 2, torchWithNext("fix the parser", "none — parser still failing")), { next: "fix the parser", launchN: 1 });
  rmSync(runDir, { recursive: true, force: true });
});

test("an empty launch torch is not a repeat", () => {
  const runDir = repeatRun({ 0: "" });
  assert.equal(repeatedNext(runDir, 1, torchWithNext("fix the parser")), null);
  rmSync(runDir, { recursive: true, force: true });
});

test("a whitespace-only difference in Next still counts as a repeat", () => {
  const runDir = repeatRun({ 1: torchWithNext("fix   the parser") });
  assert.deepEqual(repeatedNext(runDir, 2, torchWithNext("fix the\tparser  ")), { next: "fix the parser", launchN: 1 });
  rmSync(runDir, { recursive: true, force: true });
});

test("the same Next with something moved keeps the chain going", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), torchWithNext("fix the parser")), out: [result(0.1)] });
  call(w, 2, { sh: heredoc(join(runDir, "gen-2.torch.md"), torchWithNext("fix the parser", "parser clause")), out: [result(0.1)] });
  call(w, 3, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 3 });
  assert.equal(h.tells.some((m) => /Next repeated/.test(m)), false);
  done(w);
});

test("a legacy torch with no Moved section never trips the repeated-Next stop", () => {
  const legacy = "# g\n\n## Next   fix the parser";
  const runDir = repeatRun({ 1: legacy });
  assert.equal(repeatedNext(runDir, 2, legacy), null);
  rmSync(runDir, { recursive: true, force: true });
});

test("a different Next continues the chain", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), torchWithNext("fix the parser")), out: [result(0.1)] });
  call(w, 2, { sh: heredoc(join(runDir, "gen-2.torch.md"), torchWithNext("fix the lexer")), out: [result(0.1)] });
  call(w, 3, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "done", generations: 3 });
  assert.equal(h.tells.some((m) => /Next repeated/.test(m)), false);
  done(w);
});

test("a multi-line Next that differs only below its heading line is not a repeat", () => {
  const multi = (detail) => `# g\n\n## Next\nfix the parser\n${detail}\n## Moved  none`;
  const runDir = repeatRun({ 1: multi("start with the tokenizer") });
  assert.equal(repeatedNext(runDir, 2, multi("start with the grammar")), null);
  rmSync(runDir, { recursive: true, force: true });
});

test("the opener counts as the launch torch: generation 1 repeating its Next with Moved none stops the chain", async () => {
  const w = world();
  const runDir = startRun(w, { torch: "# build the thing\n\n## Next   fix the parser\n## Where  /proj" });
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), torchWithNext("fix the parser")), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "next-repeated", generations: 1 });
  assert.match(h.tells.at(-1), /Next repeated gen-0's/);
  done(w);
});

test("the repeat is checked against the torch the generation launched from when the previous generation left no torch", async () => {
  const w = world();
  const runDir = startRun(w, { check: "false" });
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), torchWithNext("fix the parser", "parser clause")), out: [result(0.1)] });
  call(w, 2, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  call(w, 3, { sh: heredoc(join(runDir, "gen-3.torch.md"), torchWithNext("fix the parser")), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "next-repeated", generations: 3 });
  assert.match(h.tells.at(-1), /Next repeated gen-1's/);
  done(w);
});

test("a repeat ending the chain is a graceful stop: the CLI exits 0", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), torchWithNext("fix the parser")), out: [result(0.1)] });
  call(w, 2, { sh: heredoc(join(runDir, "gen-2.torch.md"), torchWithNext("fix the parser")), out: [result(0.1)] });
  assert.equal(spawnSync(BIN, ["start", runDir], { cwd: w.proj, env: process.env }).status, 0);
  done(w);
});

test("a long Next is truncated in the notification but quoted whole in the log", async () => {
  const w = world();
  const runDir = startRun(w);
  const long = "fix the parser ".repeat(20).trim();
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), torchWithNext(long)), out: [result(0.1)] });
  call(w, 2, { sh: heredoc(join(runDir, "gen-2.torch.md"), torchWithNext(long)), out: [result(0.1)] });
  const h = harness();
  await runChain(runDir, h.opts);
  assert.ok(h.tells.at(-1).length - runDir.length < 200);
  assert.match(h.tells.at(-1), /…" \(/);
  assert.ok(h.logs.at(-1).includes(long));
  done(w);
});

test("a repeated BLOCKED Next is left to the triage flow, not the repeated-Next stop", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH), out: [result(0.1)] });
  call(w, 2, { sh: heredoc(join(runDir, "gen-2.torch.md"), BLOCKED_TORCH), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "blocked", generations: 2 });
  assert.equal(h.tells.some((m) => /Next repeated/.test(m)), false);
  done(w);
});

const init = (session) => ({ type: "system", subtype: "init", session_id: session });
const movedTorch = (k) => `# g\n\n## Next   step ${k + 1}\n## Moved  clause ${k}`;

test("loop: a run with no recorded cap stops at the default 10 generations", async () => {
  const w = world();
  const runDir = startRun(w);
  const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
  delete run.budgets.max_gens;
  writeFileSync(join(runDir, "run.json"), JSON.stringify(run));
  for (let k = 1; k <= 11; k++) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), movedTorch(k)), out: [result(0.01)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "capped", generations: 10 });
  assert.equal(calls(w), 10);
  assert.ok(h.tells.some((m) => /capped: 10 generations ran without DONE/.test(m)));
  done(w);
});

test("loop: three generations in a row that move nothing stop the chain with the reason in the log and the tell", async () => {
  const w = world();
  const runDir = startRun(w);
  for (const k of [1, 2, 3, 4, 5]) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), `# g\n\n## Next   go ${k}\n## Moved  none`), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "stalled", generations: 4 });
  assert.equal(calls(w), 4);
  assert.ok(h.logs.some((l) => /stopped after generation 4: stalled, 3 generations in a row moved nothing; torch stashed/.test(l)));
  assert.ok(h.tells.some((m) => /stopped after generation 4: stalled, 3 generations in a row moved nothing/.test(m)));
  assert.ok(listStashes(w.proj).some((s) => s.name.startsWith("chain-stalled") && /go 4/.test(s.body)));
  assert.deepEqual(readDriverEvents(runDir).filter((e) => e.kind === "stalled").map((e) => e.gen), [4]);
  done(w);
});

test("loop: a due review runs, and the generation after it gets its chance, before three stalled generations stop the chain", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { stall_review_gens: 3 } });
  for (const k of [1, 2, 3, 4, 5, 6]) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), `# g\n\n## Next   go ${k}\n## Moved  none`), out: [result(0.1)] });
  assert.deepEqual(await runChain(runDir, harness().opts), { outcome: "stalled", generations: 5 });
  assert.deepEqual([1, 2, 3, 4, 5].map((k) => /Review generation/.test(promptOf(w, k))), [false, false, false, true, false]);
  done(w);
});

test("loop: an untriaged BLOCKED hand-off with Moved none takes the blocked path and never counts as stalled", async () => {
  const w = world();
  const runDir = startRun(w);
  const blocked = "# g\n\n## Next   BLOCKED: which branch?\n## Moved  none";
  for (const k of [1, 2, 3]) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), blocked.replace("branch", `branch ${k}`)), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "blocked", generations: 2 });
  assert.match(promptOf(w, 2), /Triage generation/);
  assert.ok(h.tells.at(-1).includes('answer "<text>"'));
  assert.ok(listStashes(w.proj).some((s) => s.name.startsWith("chain-blocked")));
  done(w);
});

test("loop: a run with no recorded cap, blocked past generation 10, gets the default added to the generations it already ran", async () => {
  const w = world();
  const runDir = startRun(w);
  const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
  delete run.budgets.max_gens;
  writeFileSync(join(runDir, "run.json"), JSON.stringify(run));
  for (let k = 1; k <= 14; k++) writeFileSync(join(runDir, `gen-${k}.torch.md`), `${movedTorch(k)}\n`);
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.01)] });
  assert.deepEqual(await runChain(runDir, harness().opts), { outcome: "done", generations: 15 });
  assert.equal(JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")).budgets.max_gens, 24);
  done(w);
});

test("loop: a non-numeric max_gens or max_cost_usd is ignored, so it can neither disable the cap nor trip a budget", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_gens: "lots", max_cost_usd: "free" } });
  for (let k = 1; k <= 11; k++) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), movedTorch(k)), out: [result(5)] });
  assert.deepEqual(await runChain(runDir, harness().opts), { outcome: "capped", generations: 10 });
  done(w);
});

test("loop: a generation that moved something resets the stall count", async () => {
  const w = world();
  const runDir = startRun(w);
  const bodies = ["none", "none", "clause one", "none", "none"];
  bodies.forEach((moved, i) => call(w, i + 1, { sh: heredoc(join(runDir, `gen-${i + 1}.torch.md`), `# g\n\n## Next   go ${i + 1}\n## Moved  ${moved}`), out: [result(0.1)] }));
  call(w, 6, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  assert.deepEqual(await runChain(runDir, harness().opts), { outcome: "done", generations: 6 });
  done(w);
});

test("loop: DONE followed by a failing check counts toward the stall bound instead of relaunching forever", async () => {
  const w = world();
  const runDir = startRun(w, { check: "exit 1" });
  for (const k of [1, 2, 3, 4]) call(w, k, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "stalled", generations: 3 });
  assert.equal(calls(w), 3);
  assert.ok(h.logs.some((l) => /the Done-when check failed 3 times in a row, last exit 1/.test(l)));
  assert.doesNotMatch(h.logs.join("\n"), /moved nothing/);
  done(w);
});

test("loop: an optional dollar budget stops the chain once accumulated cost reaches it", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_cost_usd: 0.25 } });
  for (let k = 1; k <= 5; k++) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), movedTorch(k)), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "budget-reached", generations: 3 });
  assert.equal(calls(w), 3);
  assert.ok(h.logs.some((l) => /budget reached, \$0\.30 spent of the \$0\.25 cost budget/.test(l)));
  assert.ok(listStashes(w.proj).some((s) => s.name.startsWith("chain-budget-reached")));
  assert.ok(h.tells.some((m) => m.includes(`start ${runDir} --max-cost <usd>`)));
  assert.deepEqual(readDriverEvents(runDir).filter((e) => e.kind === "budget-reached").map((e) => e.gen), [3]);
  done(w);
});

test("loop: a run already past its budget launches nothing on restart", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_cost_usd: 0.25 } });
  for (let k = 1; k <= 5; k++) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), movedTorch(k)), out: [result(0.1)] });
  await runChain(runDir, harness().opts);
  assert.equal(calls(w), 3);
  assert.deepEqual(await runChain(runDir, harness().opts), { outcome: "budget-reached", generations: 3 });
  assert.equal(calls(w), 3);
  done(w);
});

test("loop: the budget is checked before each retry of a generation too", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_cost_usd: 0.25, retries_per_gen: 3 } });
  for (let k = 1; k <= 4; k++) call(w, k, { out: [init(`s${k}`), result(0.2)] });
  assert.deepEqual(await runChain(runDir, harness().opts), { outcome: "budget-reached", generations: 0 });
  assert.equal(calls(w), 2);
  done(w);
});

test("loop: a failed check after DONE keeps its output for a restart and for the stash", async () => {
  const w = world();
  const runDir = startRun(w, { check: "echo boom-output; exit 4" });
  for (const k of [1, 2, 3, 4]) call(w, k, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  await runChain(runDir, harness().opts);
  assert.match(readFileSync(join(runDir, "check-failure.json"), "utf8"), /boom-output/);
  assert.ok(listStashes(w.proj).some((s) => s.name.startsWith("chain-stalled") && /Last check output \(exit 4\)\nboom-output/.test(s.body)));
  done(w);
});

test("loop: with no budget set, cost never stops the chain", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_gens: 3 } });
  for (let k = 1; k <= 3; k++) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), movedTorch(k)), out: [result(500)] });
  assert.equal((await runChain(runDir, harness().opts)).outcome, "capped");
  done(w);
});

test("loop: a generation that reports no cost cannot trip the budget, and the stop record says so", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_cost_usd: 1, max_gens: 2 } });
  for (let k = 1; k <= 2; k++) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), movedTorch(k)), out: [say("no result event")] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "capped", generations: 2 });
  assert.ok(h.tells.some((m) => /capped: 2 generations ran without DONE; the \$1 cost budget could not count generations 1, 2: cost unavailable/.test(m)));
  assert.ok(h.tells.some((m) => m.includes(`start ${runDir} --max-gens <n>`)));
  done(w);
});

test("loop: one attempt that reported no cost is enough to flag its generation", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_cost_usd: 5, max_gens: 1, retries_per_gen: 1 } });
  call(w, 1, { out: [init("a"), say("no result event")] });
  call(w, 2, { sh: heredoc(join(runDir, "gen-1.torch.md"), movedTorch(1)), out: [init("b"), result(0.1)] });
  const h = harness();
  assert.equal((await runChain(runDir, h.opts)).outcome, "capped");
  assert.ok(h.tells.some((m) => /could not count generation 1: cost unavailable/.test(m)));
  done(w);
});

const CLI_PATH = fileURLToPath(new URL("../lib/cli.mjs", import.meta.url));
const liveProcess = (...argv) => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", ...argv], { stdio: "ignore" });
const driverStandIn = (runDir) => liveProcess(CLI_PATH, "start", runDir);

test("loop: a run whose driver is alive is refused by a second start, which touches nothing of the first", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'` });
  const first = driverStandIn(runDir);
  try {
    writeFileSync(join(runDir, "driver.pid"), `${first.pid}\n`);
    const h = harness();
    const r = await runChain(runDir, h.opts);
    assert.equal(r.outcome, "refused");
    assert.match(r.reason, new RegExp(`live driver, pid ${first.pid}`));
    assert.match(r.reason, /chain stop /);
    assert.equal(calls(w), 0);
    assert.equal(readFileSync(join(runDir, "driver.pid"), "utf8").trim(), String(first.pid));
    assert.equal(existsSync(join(runDir, "driver.jsonl")), false);
    assert.equal(existsSync(join(runDir, "child.pid")), false);
  } finally {
    first.kill();
  }
  done(w);
});

test("loop: a stale driver.pid (dead pid, or a pid reused by any process that is not this run's driver) is taken over", async () => {
  const w = world();
  const reused = [
    spawn("sleep", ["30"], { stdio: "ignore" }),
    liveProcess("/home/u/.rustup/toolchains/stable/bin/rust-analyzer"),
    liveProcess(CLI_PATH, "start", "/runs/some-other-run"),
    liveProcess("tail", "-f", "/runs/this/driver.log", "chain"),
  ];
  try {
    for (const stalePid of [spawnSync("true").pid, ...reused.map((p) => p.pid)]) {
      const runDir = startRun(w);
      writeFileSync(join(runDir, "driver.pid"), `${stalePid}\n`);
      call(w, calls(w) + 1, { sh: `touch '${join(runDir, "DONE")}'` });
      assert.equal((await runChain(runDir, harness().opts)).outcome, "done");
      assert.equal(existsSync(join(runDir, "driver.pid")), false);
    }
  } finally {
    reused.forEach((p) => p.kill());
  }
  done(w);
});

test("loop: a foreground driver started without a run dir, or by chain answer, still holds the lock", async () => {
  const w = world();
  for (const argv of [[CLI_PATH, "start"], [CLI_PATH, "answer", "use /x/y"]]) {
    const runDir = startRun(w);
    const first = liveProcess(...argv);
    try {
      writeFileSync(join(runDir, "driver.pid"), `${first.pid}\n`);
      assert.equal((await runChain(runDir, harness().opts)).outcome, "refused");
    } finally {
      first.kill();
    }
  }
  done(w);
});

test("loop: taking over a stale lock puts back a fresh lock that a racing start linked meanwhile", () => {
  const w = world();
  const runDir = startRun(w);
  const racer = liveProcess(CLI_PATH, "start", runDir);
  try {
    writeFileSync(join(runDir, "driver.pid"), `${racer.pid}\n`);
    discardStaleLock(runDir, spawnSync("true").pid);
    assert.equal(readFileSync(join(runDir, "driver.pid"), "utf8").trim(), String(racer.pid));
    discardStaleLock(runDir, racer.pid);
    assert.equal(existsSync(join(runDir, "driver.pid")), false);
  } finally {
    racer.kill();
  }
  done(w);
});

test("loop: a start after a stalled stop gets its generations again until three stall in a row anew", async () => {
  const w = world();
  const runDir = startRun(w);
  for (const k of [1, 2, 3, 4]) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), `# g\n\n## Next   go ${k}\n## Moved  none`), out: [result(0.1)] });
  assert.equal((await runChain(runDir, harness().opts)).outcome, "stalled");
  assert.equal(calls(w), 4);
  call(w, 5, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  assert.deepEqual(await runChain(runDir, harness().opts), { outcome: "done", generations: 5 });
  assert.equal(calls(w), 5);
  done(w);
});

test("loop: a start after a failed-check stop gets its generations again until the check fails three in a row anew", async () => {
  const w = world();
  const runDir = startRun(w, { check: "exit 1" });
  for (const k of [1, 2, 3, 4, 5, 6]) call(w, k, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  assert.equal((await runChain(runDir, harness().opts)).outcome, "stalled");
  assert.equal(calls(w), 3);
  assert.deepEqual(await runChain(runDir, harness().opts), { outcome: "stalled", generations: 3 });
  assert.equal(calls(w), 6);
  done(w);
});
