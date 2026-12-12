// engram chain tests — prompt, run setup, read model, stall review. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, rmSync, symlinkSync, utimesSync, statSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { readRun, ChainError, generationName, readDriverPid, cutThreshold } from "../lib/chain-core.mjs";
import { blockedState, blockedQuestion, closedReason, nextAction, isStalledTorch, stallCounts } from "../lib/chain-torch.mjs";
import {
  costSoFar, readDriverEvents, tailEvents, attemptsOf, feedFrom, lineAt, readRunFile, transcriptPath, runAssets, readRunAsset, isBlockingRateStatus,
} from "../lib/chain-log.mjs";
import { runSettings, generationState, generationSummaries, runState, runSummary, listRuns, liveSnapshot } from "../lib/chain-runs.mjs";
import {
  newRun, runChain, preflight, exclusivePids, buildPrompt, claudeArgs, childEnv, inspectGeneration, answerBlocked, contractText, clearRun,
} from "../lib/chain-supervisor.mjs";
import { chainRoot, runFiles, repoSlug } from "../lib/run-layout.mjs";
import { driverEvent, appendDriverEvent } from "../lib/driver-events.mjs";
import { listStashes, writeStash } from "../../torch/lib/stash.mjs";
import { savedRoot } from "../../torch/lib/paths.mjs";
import { deriveTitle } from "../lib/text.mjs";
import { world, done, startRun, result, say, heredoc, call, promptOf, harness, chain } from "./chain-helpers.mjs";

test("prompt is /goal + condition + blank line + the previous torch, with the run-dir torch path", () => {
  const prompt = buildPrompt({ goal: "Done when: hello.txt exists", runDir: "/r/run1", n: 3, torch: "# g\n\n## Next   go\n" });
  assert.equal(prompt, [
    "/goal Done when: hello.txt exists.",
    "Or this generation is done when: a torch has been written to /r/run1/gen-3.torch.md",
    "(at a work boundary, or when the chain hook asks for it past the cut), or its Next line starts with",
    "BLOCKED: quoting a Done-when clause that waits on a decision only the user can make, when no other clause can move without it.",
    "A Next line starting CLOSED: <reason> instead ends the chain: the Done-when condition can never hold.",
    "",
    "# g",
    "",
    "## Next   go",
  ].join("\n"));
});

test("the /goal argument must stay under 4000 chars", () => {
  const torch3000 = "x".repeat(3000);
  assert.ok(buildPrompt({ goal: "Done when: ok", runDir: "/r", n: 1, torch: torch3000 }).length - "/goal ".length < 4000);
  assert.throws(() => buildPrompt({ goal: "Done when: " + "g".repeat(3900), runDir: "/r", n: 1, torch: "small", torchPath: "/r/gen-0.torch.md" }), /4000/);
});

test("buildPrompt inlines a small torch and switches to the path form for a big one, both under 4000", () => {
  const small = buildPrompt({ goal: "Done when: ok", runDir: "/r", n: 2, torch: "# g\n\n## Next   go", torchPath: "/r/gen-1.torch.md" });
  assert.match(small, /## Next {3}go$/);
  assert.doesNotMatch(small, /Your torch is the file/);
  const big = buildPrompt({ goal: "Done when: ok", runDir: "/r", n: 2, torch: "x".repeat(3900), torchPath: "/r/gen-1.torch.md" });
  assert.match(big, /\n\nYour torch is the file \/r\/gen-1\.torch\.md\. Read it before anything else: it carries your Next, Where, State and Traps\.$/);
  assert.doesNotMatch(big, /xxxx/);
  for (const prompt of [small, big]) assert.ok(prompt.length - "/goal ".length < 4000);
});

test("the path form keeps the check-failure block ahead of the pointer", () => {
  const prompt = buildPrompt({ goal: "Done when: ok", runDir: "/r", n: 2, torch: "x".repeat(3900), torchPath: "/r/gen-1.torch.md", checkFailure: { code: 2, output: "boom" } });
  assert.match(prompt, /completion check exited 2.*\nboom\n\nYour torch is the file \/r\/gen-1\.torch\.md/s);
  assert.ok(prompt.length - "/goal ".length < 4000);
});

test("check output is prepended to the torch, clipped from the front to fit, and dropped when there is no room", () => {
  const checkFailure = { code: 2, output: "line\n".repeat(2000) + "THE END" };
  const prompt = buildPrompt({ goal: "Done when: ok", runDir: "/r", n: 2, torch: "x".repeat(2000), checkFailure });
  assert.ok(prompt.length - "/goal ".length < 4000);
  assert.match(prompt, /completion check exited 2/);
  assert.match(prompt, /THE END\n\nx{2000}$/);
  const tight = buildPrompt({ goal: "Done when: ok", runDir: "/r", n: 2, torch: "x".repeat(3540), checkFailure });
  assert.doesNotMatch(tight, /completion check/);
});

test("claude is launched with the exact flags, one deny-list entry per arg, and the per-run Stop hook", () => {
  const args = claudeArgs({ prompt: "/goal P", contract: "CONTRACT", runDir: "/r/run1", n: 2, cut: 110000, name: "chain-proj-run1-g2", model: "opus", effort: "high" });
  assert.deepEqual(args.slice(0, 2), ["-p", "/goal P"]);
  const flag = (name) => args[args.indexOf(name) + 1];
  assert.equal(flag("--model"), "opus");
  assert.equal(flag("--effort"), "high");
  assert.equal(flag("--permission-mode"), "bypassPermissions");
  assert.equal(flag("--permission-prompts"), "none");
  assert.equal(flag("--append-system-prompt"), "CONTRACT");
  assert.equal(flag("--output-format"), "stream-json");
  assert.ok(args.includes("--verbose"));
  const deny = args.slice(args.indexOf("--disallowedTools") + 1, args.indexOf("--settings"));
  assert.ok(deny.includes("Bash(git push --force*)") && deny.includes("Bash(engram stash*)") && deny.includes("Bash(torch stash*)") && deny.includes("Bash(torch resume*)") && deny.includes("Bash(engram torch stash*)") && deny.includes("Bash(engram torch resume*)") && deny.includes("Bash(engram resume*)") && deny.includes("Bash(dashboard stash*)") && deny.includes("Bash(dashboard torch stash*)") && deny.includes("Bash(dashboard torch resume*)") && deny.includes("Bash(dashboard resume*)") && deny.includes("Bash(*skills/capture/save.mjs*)") && deny.includes("AskUserQuestion"));
  assert.ok(!deny.includes("Bash(git push*)"));
  assert.equal(deny.length, 29);
  const settings = JSON.parse(flag("--settings"));
  assert.equal(settings.worktree.bgIsolation, "none");
  assert.equal(settings.crossSessionInbound, "accept");
  assert.deepEqual(settings.deniedMcpServers, [{ serverName: "claude.ai platform" }]);
  assert.equal(flag("--name"), "chain-proj-run1-g2");
  assert.ok(!args.includes("--strict-mcp-config"));
  const bare = claudeArgs({ prompt: "/goal P", contract: "C", runDir: "/r/run1", n: 2, cut: 110000, name: "n", model: "opus", noMcp: true });
  assert.deepEqual(bare.slice(-3), ["--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}']);
  assert.ok(!bare.includes("--effort"));
  const command = settings.hooks.Stop[0].hooks[0].command;
  assert.match(command, /^"\/.*\/node" "\/.*\/hooks\/chain-stop\.mjs" "\/r\/run1" 2 110000$/);
  assert.ok(existsSync(command.match(/"([^"]+chain-stop\.mjs)"/)[1]));
  const cutCommand = settings.hooks.PreToolUse[0].hooks[0].command;
  assert.match(cutCommand, /^"\/.*\/node" "\/.*\/hooks\/chain-cut\.mjs" "\/r\/run1" 2 110000$/);
  assert.equal(settings.hooks.PreToolUse[0].matcher, undefined);
  assert.ok(existsSync(cutCommand.match(/"([^"]+chain-cut\.mjs)"/)[1]));
});

test("child env drops nested-session markers and enables the retry watchdog", () => {
  process.env.CLAUDECODE = "1"; process.env.CLAUDE_CODE_CHILD_SESSION = "1"; process.env.CLAUDE_CODE_SESSION_ID = "abc";
  const env = childEnv();
  for (const k of ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID"]) assert.equal(env[k], undefined);
  assert.equal(env.CLAUDE_CODE_RETRY_WATCHDOG, "1");
  assert.equal(env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS, "0");
  assert.equal(env.MCP_TOOL_TIMEOUT, process.env.MCP_TOOL_TIMEOUT ?? "300000");
  delete process.env.CLAUDECODE; delete process.env.CLAUDE_CODE_CHILD_SESSION; delete process.env.CLAUDE_CODE_SESSION_ID;
});

test("child env sets ENGRAM_CHAIN_RUN to the run dir, and drops an inherited one when none is given", () => {
  process.env.ENGRAM_CHAIN_RUN = "/inherited";
  try {
    assert.equal(childEnv("/r/run1").ENGRAM_CHAIN_RUN, "/r/run1");
    assert.equal(childEnv().ENGRAM_CHAIN_RUN, undefined);
  } finally { delete process.env.ENGRAM_CHAIN_RUN; }
});

test("child env puts ~/.claude/bin on PATH once, so bare-name settings hooks resolve", () => {
  const saved = process.env.PATH;
  const bin = join(homedir(), ".claude", "bin");
  try {
    process.env.PATH = "/usr/bin:/bin";
    assert.equal(childEnv().PATH, `/usr/bin:/bin:${bin}`);
    process.env.PATH = `${bin}:/usr/bin`;
    assert.equal(childEnv().PATH, `${bin}:/usr/bin`);
  } finally { process.env.PATH = saved; }
});

test("new writes run.json, contract.md with the run dir substituted, tools/, and gen-0 from a path", () => {
  const w = world();
  process.env.CLAUDE_CODE_SESSION_ID = "origin-sess";
  const runDir = startRun(w, { torch: "# opener\n\n## Next   go\n", check: "true" });
  delete process.env.CLAUDE_CODE_SESSION_ID;
  assert.match(runDir, new RegExp(`${w.cfg}/chain/${repoSlug(w.proj)}/\\d{8}-\\d{6}$`));
  const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
  assert.equal(run.goal, "Done when: the thing exists");
  assert.equal(run.check, "true");
  assert.equal(run.cwd, w.proj);
  assert.equal(run.origin_session, "origin-sess");
  assert.deepEqual(run.budgets, { gen_wall_clock_hours: 3, max_gens: 10 });
  assert.equal(readFileSync(join(runDir, "contract.md"), "utf8"), contractText(runDir));
  assert.match(readFileSync(join(runDir, "contract.md"), "utf8"), new RegExp(`under \`${runDir}/tools/\``));
  assert.ok(existsSync(join(runDir, "tools")));
  assert.equal(readFileSync(join(runDir, "gen-0.torch.md"), "utf8"), "# opener\n\n## Next   go\n");
  done(w);
});

test("chain new --max-gens records a per-run generation cap and refuses a non-positive one", () => {
  const w = world();
  const runDir = newRun({ goal: "Done when: x", torchBody: "# o\n\n## Next   go", maxGens: 3, cwd: w.proj });
  assert.equal(readRun(runDir).budgets.max_gens, 3);
  assert.equal(runSettings(readRun(runDir)).max_gens, 3);
  for (const bad of [0, -1, 1.5, NaN]) assert.throws(() => newRun({ goal: "Done when: x", maxGens: bad, cwd: w.proj }), /--max-gens/);
  done(w);
});

test("chain new --max-cost records an optional dollar budget, absent by default, and refuses a non-positive one", () => {
  const w = world();
  const withBudget = newRun({ goal: "Done when: x", torchBody: "# o\n\n## Next   go", maxCost: 2.5, cwd: w.proj });
  assert.equal(readRun(withBudget).budgets.max_cost_usd, 2.5);
  const without = newRun({ goal: "Done when: x", torchBody: "# o\n\n## Next   go", cwd: w.proj });
  assert.equal("max_cost_usd" in readRun(without).budgets, false);
  for (const bad of [0, -1, NaN, Infinity]) assert.throws(() => newRun({ goal: "Done when: x", maxCost: bad, cwd: w.proj }), /--max-cost/);
  done(w);
});

function writeConfig(dir, config) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify(config));
}

test("chain settings: shipped default, global config fallback, project config over global", () => {
  const w = world();
  const runDir = startRun(w);
  assert.equal(runSettings(readRun(runDir)).free_disk_floor_gb, 15);
  assert.deepEqual(runSettings(readRun(runDir)).exclusive_processes, []);
  writeConfig(join(w.cfg, "engram"), { chain: { free_disk_floor_gb: 40, retries_per_gen: 5 } });
  assert.equal(runSettings(readRun(runDir)).free_disk_floor_gb, 40);
  assert.equal(runSettings(readRun(runDir)).retries_per_gen, 5);
  assert.equal(runSettings(readRun(runDir)).gen_wall_clock_hours, 3);
  writeConfig(join(w.proj, ".engram"), { chain: { free_disk_floor_gb: 7 } });
  assert.equal(runSettings(readRun(runDir)).free_disk_floor_gb, 7);
  assert.equal(runSettings(readRun(runDir)).retries_per_gen, 5);
  done(w);
});

test("a malformed global config is ignored", () => {
  const w = world();
  mkdirSync(join(w.cfg, "engram"), { recursive: true });
  writeFileSync(join(w.cfg, "engram", "config.json"), "{nope");
  assert.equal(runSettings(readRun(startRun(w))).free_disk_floor_gb, 15);
  done(w);
});

test("chain.contract_extra lines land in contract.md; the default adds none", () => {
  const w = world();
  const plain = readFileSync(join(startRun(w), "contract.md"), "utf8");
  assert.doesNotMatch(plain, /GPU|emulator/i);
  writeConfig(join(w.cfg, "engram"), { chain: { contract_extra: ["- One chain on the GPU at a time.", "", "- Second rule."] } });
  const runDir = startRun(w);
  const extra = readFileSync(join(runDir, "contract.md"), "utf8");
  assert.ok(extra.includes("- One chain on the GPU at a time.\n- Second rule.\n"));
  assert.equal(extra, contractText(runDir, ["- One chain on the GPU at a time.", "- Second rule."]));
  assert.ok(extra.endsWith("\n"));
  done(w);
});

test("chain.exclusive_processes names the processes pre-flight refuses to start beside; empty checks nothing", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(w.fake, "pgrep-hit"), "someemu");
  assert.deepEqual(exclusivePids([]), []);
  assert.deepEqual(exclusivePids(["someemu"]), ["someemu:4242"]);
  const run = readRun(runDir);
  assert.deepEqual(preflight(runDir, run, runSettings(run)), []);
  writeConfig(join(w.cfg, "engram"), { chain: { exclusive_processes: ["otheremu", "someemu"] } });
  const problems = preflight(runDir, run, runSettings(run));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /exclusive process already running \(someemu:4242\)/);
  done(w);
});

test("new --name is stored in run.json and surfaces in runSummary; without it the opener heading is the fallback", () => {
  const w = world();
  const named = newRun({ goal: "Done when: x", name: "BIF0 fix", cwd: w.proj });
  assert.equal(JSON.parse(readFileSync(join(named, "run.json"), "utf8")).name, "BIF0 fix");
  assert.equal(JSON.parse(readFileSync(join(named, "run.json"), "utf8")).no_mcp, false);
  assert.equal(JSON.parse(readFileSync(join(newRun({ goal: "Done when: x", noMcp: true, cwd: w.proj }), "run.json"), "utf8")).no_mcp, true);
  assert.equal(runSummary(named).name, "BIF0 fix");
  const unnamed = startRun(w, { torch: "# Stadium exit fix\n\n## Next   go\n" });
  assert.equal(JSON.parse(readFileSync(join(unnamed, "run.json"), "utf8")).name, null);
  assert.equal(runSummary(unnamed).name, null);
  assert.equal(runSummary(unnamed).heading, "Stadium exit fix");
  assert.equal(runSummary(named).heading, null);
  done(w);
});

test("runSummary.active is the newest mtime of the run's files", () => {
  const w = world();
  const dir = newRun({ goal: "Done when: x", cwd: w.proj });
  const later = new Date(Math.floor(Date.parse(runSummary(dir).started) / 1000) * 1000 + 3600_000);
  writeFileSync(join(dir, "gen-1.jsonl"), "");
  utimesSync(join(dir, "gen-1.jsonl"), later, later);
  assert.equal(runSummary(dir).active, later.toISOString());
  done(w);
});

test("CLI: chain new --name reaches run.json", () => {
  const w = world();
  const runDir = chain(w, ["new", "--goal", "Done when: x", "--name", "Short name"]).trim();
  assert.equal(JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")).name, "Short name");
  done(w);
});

test("new --torch resolves a partial stash slug and leaves the stash in place", () => {
  const w = world();
  writeStash(w.proj, { name: "feature-x-cam", title: "Feature X cam", body: "# stashed goal\n\n## Next   resume\n" });
  const runDir = newRun({ goal: "Done when: x", torch: "feature-x", cwd: w.proj });
  assert.match(readFileSync(join(runDir, "gen-0.torch.md"), "utf8"), /# stashed goal/);
  assert.equal(listStashes(w.proj).length, 1);
  assert.throws(() => newRun({ goal: "Done when: x", torch: "nothing-here", cwd: w.proj }), ChainError);
  assert.throws(() => newRun({ torch: "feature-x", cwd: w.proj }), /--goal/);
  done(w);
});

test("## Next parsing handles the inline heading, the line under it, and BLOCKED answers", () => {
  assert.equal(nextAction("# g\n## Next   do it\n## Where x").text, "do it");
  assert.equal(nextAction("# g\n## Next\n\nBLOCKED: why?\n## Where x").text, "BLOCKED: why?");
  assert.equal(nextAction("# g\n## Where x"), null);
  assert.equal(blockedState("# g\n## Next   do it"), null);
  assert.deepEqual(blockedState("# g\n## Next   BLOCKED: which?\n## Where x"), { line: 1, answered: false });
  assert.deepEqual(blockedState("# g\n## Next   BLOCKED: which?\nAnswer: A\n## Where x"), { line: 1, answered: true });
});

test("BLOCKED is recognised as a list item or bold, and not in mid-sentence prose", () => {
  for (const next of ["- BLOCKED: which?", "* BLOCKED: which?", "**BLOCKED:** which?", "**BLOCKED**: which?", "- **BLOCKED:** which?", "   - BLOCKED: which?"]) {
    assert.deepEqual(blockedState(`# g\n## Next\n${next}\n## Where x`), { line: 2, answered: false }, next);
    assert.equal(blockedQuestion(`# g\n## Next\n${next}\n## Where x`), "which?", next);
  }
  assert.deepEqual(blockedState("# g\n## Next\n- BLOCKED: which?\nAnswer: A\n## Where x"), { line: 2, answered: true });
  for (const next of ["**BLOCKED: which?**", "- **BLOCKED: which?**", "1. BLOCKED: which?", "+ BLOCKED: which?", "> BLOCKED: which?", "- [ ] BLOCKED: which?", "__BLOCKED:__ which?", "*BLOCKED:* which?", "- __BLOCKED: which?__"]) {
    assert.equal(blockedQuestion(`# g\n## Next\n${next}\n## Where x`), "which?", next);
  }
  assert.deepEqual(blockedState("# g\n## Next\n- BLOCKED: which?\n  Answer: A\n## Where x"), { line: 2, answered: true });
  assert.equal(closedReason("# g\n## Next\n- **CLOSED:** goal void\n"), "goal void");
  assert.equal(closedReason("# g\n## Next\n**CLOSED: goal void**\n"), "goal void");
  assert.equal(closedReason("# g\n## Next\nwe are CLOSED: soon\n"), null);
  for (const next of ["we are BLOCKED: on CI", "Not BLOCKED: keep going", "- fix the BLOCKED: state", "**BLOCKED** which?"]) {
    assert.equal(blockedState(`# g\n## Next\n${next}\n## Where x`), null, next);
  }
});

test("inspection: STOP, blocked, DONE, torch, over-cap torch, and nothing", () => {
  const w = world();
  const runDir = startRun(w);
  assert.deepEqual(inspectGeneration(runDir, 1, 3000), { kind: "none", why: "ended without a hand-off" });
  writeFileSync(join(runDir, "gen-1.torch.md"), "# g\n## Next   go\n");
  assert.equal(inspectGeneration(runDir, 1, 3000).kind, "torch");
  const over = inspectGeneration(runDir, 1, 5);
  assert.equal(over.kind, "torch");
  assert.equal(over.overcap, true);
  assert.equal(over.fit.over, over.fit.n - 5);
  writeFileSync(join(runDir, "DONE"), "");
  assert.equal(inspectGeneration(runDir, 1, 3000).kind, "done");
  writeFileSync(join(runDir, "gen-1.torch.md"), "# g\n## Next   BLOCKED: which?\n");
  assert.equal(inspectGeneration(runDir, 1, 3000).kind, "blocked");
  writeFileSync(join(runDir, "STOP"), "");
  assert.equal(inspectGeneration(runDir, 1, 3000).kind, "stopped");
  done(w);
});

test("cost ledger sums total_cost_usd from result events across generations and ignores the rest", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.jsonl"), [say("hi"), result(1.25)].map((e) => JSON.stringify(e)).join("\n") + "\ngarbage\n");
  writeFileSync(join(runDir, "gen-2.jsonl"), JSON.stringify(result(0.5)) + "\n" + JSON.stringify({ type: "result", total_cost_usd: "x" }) + "\n");
  assert.equal(costSoFar(runDir), 1.75);
  done(w);
});

test("answer inserts a line directly under the BLOCKED line of the newest blocked torch", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   BLOCKED: which branch?\n## Where  /proj\n");
  assert.equal(answerBlocked(runDir, "main"), 1);
  assert.equal(readFileSync(join(runDir, "gen-1.torch.md"), "utf8"), "# g\n\n## Next   BLOCKED: which branch?\nAnswer: main\n## Where  /proj\n");
  assert.equal(readFileSync(join(runDir, "ANSWER"), "utf8"), "main\n");
  assert.throws(() => answerBlocked(runDir, ""), /answer text/);
  done(w);
});

test("answer refuses unless the newest torch is an unanswered BLOCKED, and never touches an older torch or adds a second Answer", () => {
  const w = world();
  const runDir = startRun(w);
  const blocked = "# g\n\n## Next   BLOCKED: which branch?\n## Where  /proj\n";
  writeFileSync(join(runDir, "gen-1.torch.md"), blocked);
  writeFileSync(join(runDir, "gen-2.torch.md"), "# g\n\n## Next   go\n");
  assert.throws(() => answerBlocked(runDir, "main"), /not an unanswered BLOCKED/);
  assert.equal(readFileSync(join(runDir, "gen-1.torch.md"), "utf8"), blocked);
  assert.equal(existsSync(join(runDir, "ANSWER")), false);
  writeFileSync(join(runDir, "gen-2.torch.md"), blocked);
  answerBlocked(runDir, "main");
  assert.throws(() => answerBlocked(runDir, "again"), /not an unanswered BLOCKED/);
  assert.equal((readFileSync(join(runDir, "gen-2.torch.md"), "utf8").match(/^Answer:/gm) || []).length, 1);
  assert.equal(readFileSync(join(runDir, "gen-1.torch.md"), "utf8"), blocked);
  done(w);
});

// ---- dashboard read model ---------------------------------------------------

const T0 = Date.parse("2026-10-12T10:00:00Z");
const at = (sec) => new Date(T0 + sec * 1000).toISOString();
const usage = (input, cacheRead, cacheCreate, output = 0) => ({
  input_tokens: input, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheCreate, output_tokens: output,
});
const init = (session, sec, model = "claude-test") => ({ type: "system", subtype: "init", session_id: session, model, timestamp: at(sec) });
const turn = (id, sec, content, u, extra = {}) => ({
  type: "assistant", timestamp: at(sec), parent_tool_use_id: null, message: { id, model: "claude-test", content, usage: u }, ...extra,
});
const toolUse = (id, name, input) => ({ type: "tool_use", id, name, input });
const toolResult = (id, sec) => ({ type: "user", timestamp: at(sec), parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
const jsonl = (events) => events.map((e) => JSON.stringify(e)).join("\n") + "\n";
const SESSION_A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const SESSION_B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

const ATTEMPT_ONE = [
  init(SESSION_A, 0),
  turn("m1", 1, [{ type: "text", text: "first attempt line one\nfirst attempt line two" }], usage(10, 1000, 100, 5)),
  turn("s1", 2, [{ type: "text", text: "synthetic" }], usage(0, 0, 0), { message: { id: "s1", model: "<synthetic>", content: [{ type: "text", text: "" }], usage: usage(0, 0, 0) } }),
  { type: "result", subtype: "success", timestamp: at(10), total_cost_usd: 0.5 },
  { type: "rate_limit_event", rate_limit_info: { status: "rejected" } },
];
const ATTEMPT_TWO = [
  init(SESSION_B, 100),
  turn("m2", 101, [{ type: "text", text: "second attempt starts\n\n" }, toolUse("t1", "Bash", { command: "ls -la" })], usage(20, 2000, 200, 7)),
  turn("m3", 102, [{ type: "text", text: "sidechain chatter" }], usage(99999, 0, 0), { parent_tool_use_id: "t0", isSidechain: true }),
  toolResult("t1", 103),
  turn("m4", 104, [{ type: "text", text: "reading the file" }], usage(30, 3000, 300, 9)),
  turn("m4", 104, [toolUse("t2", "Read", { file_path: "/x/y.txt" })], usage(30, 3000, 300, 9)),
  turn("s2", 105, [{ type: "text", text: "" }], usage(0, 0, 0), { message: { id: "s2", model: "<synthetic>", content: [{ type: "text", text: "" }], usage: usage(0, 0, 0) } }),
  { type: "rate_limit_event", rate_limit_info: { status: "allowed" } },
];

function fixtureRun(w) {
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([...ATTEMPT_ONE, ...ATTEMPT_TWO]));
  return runDir;
}

test("generationName is <name or goal title> · g<n>, and the contract carries the user-message exception", () => {
  const w = world();
  const runDir = startRun(w);
  const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
  assert.equal(generationName(runDir, 3), `${deriveTitle(run.goal)} · g3`);
  writeFileSync(join(runDir, "run.json"), JSON.stringify({ ...run, name: "  admin redesign finish " }));
  assert.equal(generationName(runDir, 2), "admin redesign finish · g2");
  writeFileSync(join(runDir, "run.json"), JSON.stringify({ ...run, name: "   " }));
  assert.equal(generationName(runDir, 1), `${deriveTitle(run.goal)} · g1`);
  const bullets = contractText("/r").split("\n");
  const noHuman = bullets.findIndex((l) => l.startsWith("- No human reads this session"));
  assert.equal(bullets[noHuman + 1], "- A message that arrives from the user's own session or from a dashboard mid-generation is the one exception: treat it as the user's instruction for this generation.");
  done(w);
});

test("attemptsOf splits one jsonl on every init and derives each attempt", () => {
  const w = world();
  const runDir = fixtureRun(w);
  const [one, two] = attemptsOf(runDir, 1);
  assert.equal(attemptsOf(runDir, 1).length, 2);
  assert.deepEqual(one, {
    sessionId: SESSION_A, model: "claude-test", startedAt: at(0), endedAt: at(10), turns: 2, cost: 0.5,
    contextTokens: 1110, lastEventType: "rate_limit_event", rateLimited: true, subagents: [],
  });
  assert.equal(two.sessionId, SESSION_B);
  assert.equal(two.startedAt, at(100));
  assert.equal(two.endedAt, at(105));
  assert.equal(two.turns, 4);
  assert.equal(two.cost, null);
  assert.equal(two.contextTokens, 3330);
  assert.equal(two.lastEventType, "rate_limit_event");
  assert.equal(two.rateLimited, false);
  done(w);
});

test("attempt subagents group by type, the model the subagent logged, and the spawn's or its definition's effort", () => {
  const w = world();
  const runDir = startRun(w);
  const pluginDir = join(w.base, "plug");
  mkdirSync(join(pluginDir, "agents"), { recursive: true });
  writeFileSync(join(pluginDir, "agents", "analyst.md"), "---\nname: analyst\nmodel: sonnet\neffort: high\n---\nbody\n");
  const sub = (parent, sec, model) => ({ type: "assistant", timestamp: at(sec), parent_tool_use_id: parent, message: { id: `s${parent}${sec}`, model, content: [{ type: "text", text: "x" }] } });
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([
    { ...init(SESSION_A, 0), plugins: [{ name: "p", path: pluginDir }] },
    turn("m1", 1, [toolUse("a1", "Agent", { subagent_type: "p:analyst" }), toolUse("a2", "Agent", { subagent_type: "p:analyst" })], usage(1, 1, 1)),
    sub("a1", 2, "claude-sonnet-5-5"), sub("a2", 2, "claude-sonnet-5-5"), sub("a1", 3, "<synthetic>"),
    turn("m2", 4, [toolUse("a3", "Task", { subagent_type: "Explore", model: "haiku", effort: "low" }), toolUse("a4", "Agent", { description: "x" })], usage(1, 1, 1)),
    sub("a3", 5, "claude-haiku-5-5"),
  ]));
  assert.deepEqual(attemptsOf(runDir, 1)[0].subagents, [
    { type: "p:analyst", model: "claude-sonnet-5-5", effort: "high", count: 2 },
    { type: "Explore", model: "claude-haiku-5-5", effort: "low", count: 1 },
    { type: "general-purpose", model: null, effort: null, count: 1 },
  ]);
  done(w);
});

test("generationSummaries reads each attempt's model and effort from the driver launch events", () => {
  const w = world();
  const runDir = fixtureRun(w);
  appendDriverEvent(runDir, driverEvent("launch", { gen: 1, attempt: 1, from: 0, cut: 1, model: "opus", effort: "medium" }, "2026-10-12T10:00:00.000Z"));
  appendDriverEvent(runDir, driverEvent("launch", { gen: 1, attempt: 2, from: 0, cut: 1, model: "sonnet", effort: null }, "2026-10-12T10:01:00.000Z"));
  const g1 = generationSummaries(runDir)[1];
  assert.deepEqual(g1.attempts.map((a) => a.launch), [{ model: "opus", effort: "medium" }, { model: "sonnet", effort: null }]);
  done(w);
});

const wakeResult = (sec, usd, turns) => ({ type: "result", subtype: "success", timestamp: at(sec), total_cost_usd: usd, num_turns: turns });

test("subagent wakes re-init the same session: one attempt, cost is the latest cumulative result, turns sum", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([
    init(SESSION_A, 0), turn("m1", 1, [{ type: "text", text: "spawn" }], usage(10, 1000, 100, 5)), wakeResult(10, 3, 4),
    init(SESSION_A, 20), turn("m2", 21, [{ type: "text", text: "wake one" }], usage(10, 2000, 100, 5)), wakeResult(30, 5, 2),
    init(SESSION_A, 40), wakeResult(50, 5.5, 1),
  ]));
  const attempts = attemptsOf(runDir, 1);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].sessionId, SESSION_A);
  assert.equal(attempts[0].cost, 5.5);
  assert.equal(attempts[0].turns, 7);
  assert.equal(attempts[0].startedAt, at(0));
  assert.equal(attempts[0].endedAt, at(50));
  assert.equal(costSoFar(runDir), 5.5);
  assert.equal(generationSummaries(runDir)[1].cost, 5.5);
  done(w);
});

test("a retry with a new session id is a new attempt and costs add across attempts", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([
    init(SESSION_A, 0), wakeResult(10, 3, 4), init(SESSION_A, 20), wakeResult(30, 5, 2),
    init(SESSION_B, 100), wakeResult(110, 2, 3), init(SESSION_B, 120), wakeResult(130, 2.5, 1),
  ]));
  const attempts = attemptsOf(runDir, 1);
  assert.deepEqual(attempts.map((a) => [a.sessionId, a.cost, a.turns]), [[SESSION_A, 5, 6], [SESSION_B, 2.5, 4]]);
  assert.equal(costSoFar(runDir), 7.5);
  assert.equal(generationSummaries(runDir)[1].cost, 7.5);
  done(w);
});

test("feedFrom drops a same-session re-init and numbers real retries by session", () => {
  const w = world();
  const file = join(w.base, "wakes.jsonl");
  writeFileSync(file, jsonl([
    init(SESSION_A, 0), say("one"), wakeResult(10, 1, 1), init(SESSION_A, 20), say("two"), wakeResult(30, 1, 1),
    init(SESSION_B, 100), say("three"),
  ]));
  const { items } = feedFrom(file);
  assert.deepEqual(items.map((i) => i.kind), ["attempt", "text", "end", "text", "end", "attempt", "text"]);
  assert.deepEqual(items.filter((i) => i.kind === "attempt").map((i) => [i.attempt, i.sessionId]), [[1, SESSION_A], [2, SESSION_B]]);
  done(w);
});

test("rateLimited needs a newest rate_limit_event with a blocking status", () => {
  const w = world();
  const runDir = startRun(w);
  const limited = (info) => ({ type: "rate_limit_event", ...(info ? { rate_limit_info: info } : {}) });
  const rateLimitedAfter = (event) => {
    writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([init(SESSION_A, 0), event]));
    return [attemptsOf(runDir, 1)[0].rateLimited, liveSnapshot(runDir).rateLimited];
  };
  assert.deepEqual(rateLimitedAfter(limited({ status: "rejected" })), [true, true]);
  assert.deepEqual(rateLimitedAfter(limited({ status: "allowed" })), [false, false]);
  assert.deepEqual(rateLimitedAfter(limited({ status: "allowed_warning" })), [false, false]);
  assert.deepEqual(rateLimitedAfter(limited({ status: "some_future_status" })), [true, true]);
  assert.deepEqual(rateLimitedAfter(limited({})), [false, false]);
  assert.deepEqual(rateLimitedAfter(limited()), [false, false]);
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([init(SESSION_A, 0), limited({ status: "rejected" }), say("recovered")]));
  assert.equal(attemptsOf(runDir, 1)[0].rateLimited, false);
  done(w);
});

test("isBlockingRateStatus treats only allowed and allowed_warning as non-blocking", () => {
  assert.equal(isBlockingRateStatus("allowed"), false);
  assert.equal(isBlockingRateStatus("allowed_warning"), false);
  assert.equal(isBlockingRateStatus("rejected"), true);
  assert.equal(isBlockingRateStatus("some_future_status"), true);
  assert.equal(isBlockingRateStatus(undefined), false);
  assert.equal(isBlockingRateStatus(42), false);
});

test("attemptsOf tolerates a missing file, an empty file, malformed lines, and a log with no init", () => {
  const w = world();
  const runDir = startRun(w);
  assert.deepEqual(attemptsOf(runDir, 7), []);
  writeFileSync(join(runDir, "gen-7.jsonl"), "");
  assert.deepEqual(attemptsOf(runDir, 7), []);
  writeFileSync(join(runDir, "gen-7.jsonl"), `not json\n${JSON.stringify(say("hi"))}\n{"type":"assis`);
  const [only] = attemptsOf(runDir, 7);
  assert.equal(only.sessionId, null);
  assert.equal(only.turns, 1);
  assert.equal(only.contextTokens, null);
  done(w);
});

test("readDriverEvents is empty for a run with no driver.jsonl, whether or not a driver.log is there", () => {
  const w = world();
  const runDir = startRun(w);
  assert.deepEqual(readDriverEvents(runDir), []);
  writeFileSync(join(runDir, "driver.log"), "2026-10-12T19:27:27.686Z generation 4 attempt 1: launching from gen-3.torch.md, cut 110000\n");
  assert.deepEqual(readDriverEvents(runDir), []);
  done(w);
});

test("tailEvents consumes whole lines only: next stops before a partial trailing line and resumes from it", () => {
  const w = world();
  const file = join(w.base, "tail.jsonl");
  assert.deepEqual(tailEvents(file), { events: [], next: 0 });
  writeFileSync(file, "");
  assert.deepEqual(tailEvents(file), { events: [], next: 0 });
  const first = `${JSON.stringify({ n: 1, text: "caf\u00e9" })}\nnot json\n`;
  const second = JSON.stringify({ n: 2 });
  writeFileSync(file, first + second.slice(0, 5));
  const a = tailEvents(file);
  assert.deepEqual(a.events, [{ n: 1, text: "caf\u00e9" }]);
  assert.equal(a.next, Buffer.byteLength(first));
  assert.deepEqual(tailEvents(file, a.next), { events: [], next: a.next });
  writeFileSync(file, first + second + "\n");
  const b = tailEvents(file, a.next);
  assert.deepEqual(b.events, [{ n: 2 }]);
  assert.equal(b.next, Buffer.byteLength(first + second + "\n"));
  done(w);
});

const FEED_SESSION = "dddddddd-4444-4444-8444-dddddddddddd";
const FEED_LOG = [
  init(FEED_SESSION, 0),
  { type: "system", subtype: "hook_started", hook_name: "SessionStart" },
  { type: "system", subtype: "thinking_tokens", estimated_tokens: 5 },
  { type: "system", subtype: "session_title_changed", title: "t" },
  turn("s0", 1, [{ type: "text", text: "" }], usage(0, 0, 0), { message: { id: "s0", model: "<synthetic>", content: [{ type: "text", text: "" }], usage: usage(0, 0, 0) } }),
  turn("m1", 2, [{ type: "thinking", thinking: "", signature: "abc" }, { type: "thinking", thinking: "weighing it" }, { type: "text", text: "starting" }], usage(10, 1000, 100, 5)),
  turn("m2", 3, [toolUse("t1", "Bash", { command: `ls ${"x".repeat(5000)}\nsecond line`, description: "list" })], usage(10, 1000, 100, 5)),
  toolResult("t1", 4),
  turn("m3", 5, [toolUse("t2", "Task", { description: "dig", prompt: "p" })], usage(10, 1000, 100, 5)),
  { type: "system", subtype: "task_started", task_id: "k1", tool_use_id: "t2", description: "dig around" },
  turn("c1", 6, [toolUse("t3", "Read", { file_path: "/a/b.txt" })], usage(1, 1, 1), { parent_tool_use_id: "t2" }),
  { type: "user", timestamp: at(7), parent_tool_use_id: "t2", message: { content: [{ type: "tool_result", tool_use_id: "t3", is_error: true, content: [{ type: "image", source: {} }, { type: "text", text: "y".repeat(3500) }] }] } },
  { type: "system", subtype: "task_notification", task_id: "k1", tool_use_id: "t2", status: "completed", summary: "dig done" },
  { type: "tool_progress", tool_use_id: "t2-heartbeat-0", parent_tool_use_id: "t2" },
  { type: "rate_limit_event", rate_limit_info: { status: "allowed" } },
  { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1790000000 } },
  { type: "result", subtype: "success", timestamp: at(9), total_cost_usd: 2.5, num_turns: 3, duration_ms: 9000, is_error: false },
];

test("feedFrom normalizes a log into kinds, clips inputs and previews, nests by parent, and drops the noise", () => {
  const w = world();
  const file = join(w.base, "feed.jsonl");
  writeFileSync(file, jsonl(FEED_LOG));
  const { items, next, size } = feedFrom(file);
  assert.equal(next, size);
  assert.equal(size, statSync(file).size);
  assert.deepEqual(items.map((i) => i.kind), ["attempt", "thinking", "text", "tool", "result", "tool", "task", "tool", "result", "task", "rate", "end"]);

  const [attempt, thinking, text, bash, bashResult, task, started, read, readResult, notified, rate, end] = items;
  assert.equal(attempt.attempt, 1);
  assert.equal(attempt.sessionId, FEED_SESSION);
  assert.equal(attempt.at, 0);
  assert.equal(thinking.text, "weighing it");
  assert.equal(text.text, "starting");
  assert.equal(bash.id, "t1");
  assert.equal(bash.name, "Bash");
  assert.equal(bash.summary.length, 200);
  assert.ok(bash.summary.startsWith("ls xxxx"));
  assert.ok(!bash.summary.includes("second line"));
  assert.match(bash.input.command, /… \[\d+ more chars\]$/);
  assert.ok(bash.input.command.length < 4200);
  assert.equal(bash.input.description, "list");
  assert.equal(bash.parent, null);
  assert.deepEqual([bashResult.toolUseId, bashResult.preview, bashResult.truncated, bashResult.isError], ["t1", "ok", false, false]);
  assert.deepEqual([task.id, task.summary], ["t2", "dig"]);
  assert.deepEqual([started.status, started.description, started.toolUseId], ["started", "dig around", "t2"]);
  assert.equal(read.parent, "t2");
  assert.deepEqual([readResult.parent, readResult.isError, readResult.truncated, readResult.preview.length], ["t2", true, true, 3000]);
  assert.ok(readResult.preview.startsWith("[image]\nyyy"));
  assert.equal(readResult.images, 1);
  assert.equal("images" in bashResult, false);
  assert.deepEqual([notified.status, notified.description], ["completed", "dig done"]);
  assert.deepEqual([rate.status, rate.resetsAt], ["rejected", 1790000000]);
  assert.deepEqual([end.cost, end.turns, end.durationMs, end.isError, end.subtype], [2.5, 3, 9000, false, "success"]);
  for (const item of items) assert.equal(typeof lineAt(file, item.at).event.type, "string");
  done(w);
});

test("feedFrom is incremental: it resumes from next, stops before a partial line, honors the item limit, and numbers attempts across calls", () => {
  const w = world();
  const file = join(w.base, "feed.jsonl");
  const first = jsonl([init(SESSION_A, 0), say("one")]);
  const second = jsonl([init(SESSION_B, 100), say("two")]);
  const partial = JSON.stringify(say("three"));
  writeFileSync(file, first + second.slice(0, 20));
  const a = feedFrom(file);
  assert.deepEqual(a.items.map((i) => i.kind), ["attempt", "text"]);
  assert.equal(a.next, Buffer.byteLength(first));
  assert.deepEqual(feedFrom(file, a.next), { items: [], next: a.next, size: Buffer.byteLength(first) + 20 });

  writeFileSync(file, first + second + partial.slice(0, 10));
  const b = feedFrom(file, a.next);
  assert.deepEqual(b.items.map((i) => [i.kind, i.attempt ?? i.text]), [["attempt", 2], ["text", "two"]]);
  assert.equal(b.next, Buffer.byteLength(first + second));
  assert.equal(b.items[0].at, Buffer.byteLength(first));

  writeFileSync(file, first + second);
  const limited = feedFrom(file, 0, 1);
  assert.equal(limited.items.length, 1);
  assert.equal(limited.next, JSON.stringify(init(SESSION_A, 0)).length + 1);
  assert.deepEqual(feedFrom(join(w.base, "missing.jsonl")), { items: [], next: 0, size: 0 });
  done(w);
});

test("lineAt returns the full event on the line starting at that byte and rejects anything else", () => {
  const w = world();
  const file = join(w.base, "line.jsonl");
  const big = say("z".repeat(100));
  const lines = [JSON.stringify(init(SESSION_A, 0)), JSON.stringify(big)];
  writeFileSync(file, lines.join("\n") + "\n");
  assert.deepEqual(lineAt(file, 0), { event: init(SESSION_A, 0) });
  assert.deepEqual(lineAt(file, lines[0].length + 1), { event: big });
  assert.throws(() => lineAt(file, 5), /not the start of a line/);
  assert.throws(() => lineAt(file, lines[0].length), /not the start of a line/);
  assert.throws(() => lineAt(file, -1), ChainError);
  assert.throws(() => lineAt(file, 1.5), ChainError);
  assert.throws(() => lineAt(file, NaN), ChainError);
  assert.throws(() => lineAt(file, lines.join("\n").length + 1), /past the end/);
  assert.throws(() => lineAt(join(w.base, "missing.jsonl"), 0), ChainError);
  writeFileSync(file, lines[0] + "\n" + lines[1]);
  assert.throws(() => lineAt(file, lines[0].length + 1), /not complete/);
  writeFileSync(file, "not json\n");
  assert.throws(() => lineAt(file, 0), /not a JSON event/);
  writeFileSync(file, `${"a".repeat((4 << 20) + 10)}\n`);
  assert.throws(() => lineAt(file, 0), /larger than/);
  done(w);
});

test("runFiles lists what exists and readRunFile serves only that list, never a traversal or a symlink out of the run", () => {
  const w = world();
  const runDir = startRun(w);
  assert.deepEqual(runFiles(runDir), ["contract.md"]);
  writeFileSync(join(runDir, "driver.log"), "2026-10-12T10:00:00.000Z hello\n");
  mkdirSync(join(runDir, "notes"));
  writeFileSync(join(runDir, "notes", "b.md"), "# b");
  writeFileSync(join(runDir, "notes", "a.md"), "# a");
  writeFileSync(join(runDir, "notes", "skip.txt"), "no");
  writeFileSync(join(w.base, "secret.md"), "secret");
  symlinkSync(join(w.base, "secret.md"), join(runDir, "notes", "escape.md"));
  assert.deepEqual(runFiles(runDir), ["contract.md", "driver.log", "notes/a.md", "notes/b.md", "notes/escape.md"]);
  assert.deepEqual(readRunFile(runDir, "notes/a.md"), { path: "notes/a.md", text: "# a", truncated: false });
  assert.equal(readRunFile(runDir, "driver.log").text, "2026-10-12T10:00:00.000Z hello\n");
  for (const bad of ["../run.json", "run.json", "notes/../run.json", "notes/skip.txt", "/etc/passwd", "notes/escape.md", "gen-0.torch.md", "", undefined]) {
    assert.throws(() => readRunFile(runDir, bad), ChainError, String(bad));
  }
  done(w);
});

test("the log memo reuses an unchanged file, continues an appended one from its last line, and reparses a rewritten one", () => {
  const w = world();
  const runDir = startRun(w);
  const file = join(runDir, "gen-1.jsonl");
  writeFileSync(file, jsonl([init(SESSION_A, 0), turn("m1", 1, [{ type: "text", text: "aaaa" }], usage(10, 100, 0))]));
  const stamp = statSync(file);
  assert.equal(attemptsOf(runDir, 1)[0].turns, 1);

  writeFileSync(file, jsonl([init(SESSION_A, 0), turn("m1", 1, [{ type: "text", text: "bbbb" }], usage(99, 100, 0))]));
  utimesSync(file, stamp.atime, stamp.mtime);
  assert.equal(attemptsOf(runDir, 1)[0].contextTokens, 110, "same size and mtime: the memo answers without reparsing");

  appendFileSync(file, jsonl([turn("m2", 2, [{ type: "text", text: "cc" }], usage(20, 200, 0)), { type: "result", total_cost_usd: 1 }]));
  const grown = attemptsOf(runDir, 1)[0];
  assert.deepEqual([grown.turns, grown.contextTokens, grown.cost], [2, 220, 1]);
  assert.equal(costSoFar(runDir), 1);
  assert.equal(liveSnapshot(runDir).lastSaid.at(-1), "cc");

  appendFileSync(file, `${JSON.stringify(turn("m3", 3, [{ type: "text", text: "half" }], usage(1, 1, 0))).slice(0, 30)}`);
  assert.equal(attemptsOf(runDir, 1)[0].turns, 2, "a partial trailing line is not counted");
  appendFileSync(file, `${JSON.stringify(turn("m3", 3, [{ type: "text", text: "half" }], usage(1, 1, 0))).slice(30)}\n`);
  assert.equal(attemptsOf(runDir, 1)[0].turns, 3);

  writeFileSync(file, jsonl([init(SESSION_B, 0), turn("n1", 1, [{ type: "text", text: "fresh" }], usage(5, 5, 0))]));
  const rewritten = attemptsOf(runDir, 1);
  assert.deepEqual([rewritten.length, rewritten[0].sessionId, rewritten[0].turns, rewritten[0].cost], [1, SESSION_B, 1, null]);
  rmSync(file);
  assert.deepEqual(attemptsOf(runDir, 1), []);
  done(w);
});

test("an ended attempt reports the result's num_turns; a running one counts its assistant events", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([init(SESSION_A, 0), say("a"), say("b")]));
  assert.equal(attemptsOf(runDir, 1)[0].turns, 2);
  appendFileSync(join(runDir, "gen-1.jsonl"), jsonl([{ type: "result", total_cost_usd: 1, num_turns: 9 }]));
  assert.equal(attemptsOf(runDir, 1)[0].turns, 9);
  done(w);
});

test("generation summaries carry from: the index of the newest earlier torch", () => {
  const w = world();
  const runDir = fixtureRun(w);
  writeFileSync(join(runDir, "gen-2.jsonl"), jsonl([init(SESSION_B, 0)]));
  writeFileSync(join(runDir, "gen-3.jsonl"), jsonl([init(SESSION_A, 0)]));
  writeFileSync(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   go\n");
  assert.deepEqual(generationSummaries(runDir).map((g) => g.from), [null, 0, 1, 1]);
  done(w);
});

test("generationState reaches every branch from torches, marks, child liveness and driver events", () => {
  const w = world();
  const runDir = startRun(w);
  const torch = (n, body) => writeFileSync(join(runDir, `gen-${n}.torch.md`), body);
  for (let n = 1; n <= 10; n++) writeFileSync(join(runDir, `gen-${n}.jsonl`), "");
  torch(1, "# g\n\n## Next   keep going\n");
  torch(2, "# g\n\n## Next   BLOCKED: which port?\n");
  torch(3, "# g\n\n## Next   BLOCKED: which port?\nAnswer: 8080\n");
  const events = [
    driverEvent("check-failed", { gen: 4, code: 1 }),
    driverEvent("generation-ended", { gen: 5, attempt: 1, how: "timeout", found: "none", overcap: false, why: "ended without a hand-off", spent: 1 }),
    driverEvent("generation-ended", { gen: 6, attempt: 1, how: "exit", exit: 143, found: "stopped", overcap: false, why: null, spent: 0 }),
    driverEvent("generation-ended", { gen: 7, attempt: 1, how: "launch-error", error: "spawn claude ENOENT", found: "none", overcap: false, why: "ended without a hand-off", spent: 0 }),
    driverEvent("generation-ended", { gen: 8, attempt: 1, how: "timeout", found: "none", overcap: false, why: "ended without a hand-off", spent: 1 }),
    driverEvent("gave-up", { gen: 8, attempts: 4 }),
    driverEvent("generation-ended", { gen: 9, attempt: 1, how: "exit", exit: 1, found: "none", overcap: false, why: "ended without a hand-off", spent: 0.1 }),
    driverEvent("retrying", { gen: 9, attempt: 1, seconds: 30 }),
  ];
  for (const event of events) appendDriverEvent(runDir, event);
  const state = (n, childAlive = false) => generationState(runDir, n, { latest: 10, childAlive });

  assert.equal(state(0), "opener");
  assert.equal(state(1), "handed-off");
  assert.equal(state(2), "handed-off");
  assert.equal(state(3), "answered");
  torch(3, "# g\n\n## Next   BLOCKED: which port?\n");
  assert.equal(state(2), "handed-off");
  assert.equal(state(3), "blocked");
  torch(3, "# g\n\n## Next   BLOCKED: which port?\nAnswer: 8080\n");
  assert.equal(state(4), "check-failed");
  assert.equal(state(5), "timed-out");
  assert.equal(state(6), "stopped");
  assert.equal(state(7), "launch-error");
  assert.equal(state(8), "gave-up");
  assert.equal(state(9), "ended");
  assert.equal(state(10), "ended");
  assert.equal(state(10, true), "running");
  assert.equal(state(9, true), "ended");
  writeFileSync(join(runDir, "DONE"), "");
  assert.equal(state(10), "done");
  assert.equal(state(9), "ended");
  assert.equal(generationState(runDir, 0, { latest: 10, childAlive: false }), "opener");

  const summaries = generationSummaries(runDir);
  assert.deepEqual(summaries.map((g) => g.n), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(summaries[8].state, "gave-up");
  assert.deepEqual(summaries[8].driverLines, [
    { ts: events[4].ts, kind: "generation-ended", text: events[4].text, display: events[4].display },
    { ts: events[5].ts, kind: "gave-up", text: events[5].text, display: "gave up after 4 attempts" },
  ]);
  done(w);
});

test("generationSummaries carries attempts, session, duration, cost, context, and the torch fields", () => {
  const w = world();
  const runDir = fixtureRun(w);
  writeFileSync(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   BLOCKED: pick one\n");
  appendDriverEvent(runDir, driverEvent("launch", { gen: 1, attempt: 1, from: 0, cut: 1, model: "opus", effort: null }, "2026-10-12T10:00:00.000Z"));
  const [opener, g1] = generationSummaries(runDir);
  assert.equal(opener.state, "opener");
  assert.equal(opener.torch.next, "step one");
  assert.deepEqual(opener.attempts, []);
  assert.equal(opener.sessionId, null);
  assert.equal(g1.state, "blocked");
  assert.equal(g1.attempts.length, 2);
  assert.equal(g1.sessionId, SESSION_B);
  assert.equal(g1.durationMs, 10_000 + 5_000);
  assert.equal(g1.cost, 0.5);
  assert.equal(g1.contextTokens, 3330);
  assert.deepEqual(g1.torch, { body: "# g\n\n## Next   BLOCKED: pick one", next: "BLOCKED: pick one", blocked: true, answered: false });
  assert.deepEqual(g1.driverLines, [{ ts: "2026-10-12T10:00:00.000Z", kind: "launch", text: "generation 1 attempt 1: launching from gen-0.torch.md, cut 1, model opus, effort default", display: "launching from gen-0.torch.md, cut 1, model opus, effort default" }]);
  done(w);
});

test("generationSummaries lists dashboard messages from the session transcript: queued, then delivered by remove or dequeue", () => {
  const w = world();
  const runDir = fixtureRun(w);
  const dashboard = (text) => `<cross-session-message from-name="engram dashboard">\n${text}\n</cross-session-message>`;
  const peer = `<cross-session-message from-name="other-repo-66" from-mode="bypass">\nrelayed\n</cross-session-message>`;
  const op = (operation, sec, content) => ({ type: "queue-operation", operation, timestamp: at(sec), sessionId: SESSION_B, ...(content === undefined ? {} : { content }) });
  const file = transcriptPath(w.proj, SESSION_B);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, jsonl([
    { type: "user", timestamp: at(0) },
    op("enqueue", 1, dashboard("by remove")),
    op("enqueue", 2, peer),
    op("enqueue", 3, dashboard("by dequeue </cross-session-message> inside")),
    op("enqueue", 4, dashboard("still waiting")),
    { ...op("remove", 5, dashboard("by remove")), reason: "absorbed_mid_turn" },
    op("dequeue", 6),
    op("dequeue", 7),
  ]));
  const messages = () => generationSummaries(runDir)[1].messages;
  const text = (m) => m.text;
  assert.deepEqual(messages().map(text), ["by remove", "by dequeue </cross-session-message> inside", "still waiting"]);
  assert.deepEqual(messages().map((m) => [m.state, m.ts, m.deliveredAt]), [
    ["delivered", at(1), at(5)], ["delivered", at(3), at(7)], ["queued", at(4), null],
  ]);

  appendFileSync(file, jsonl([op("dequeue", 8), op("enqueue", 9, dashboard("later"))]));
  assert.deepEqual(messages().map((m) => [m.text, m.state, m.deliveredAt]), [
    ["by remove", "delivered", at(5)], ["by dequeue </cross-session-message> inside", "delivered", at(7)],
    ["still waiting", "delivered", at(8)], ["later", "queued", null],
  ]);
  assert.equal(new Set(messages().map((m) => m.id)).size, 4);
  assert.deepEqual(generationSummaries(runDir)[0].messages, []);
  done(w);
});

function backdate(runDir) {
  const p = join(runDir, "run.json");
  writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf8")), started: new Date(Date.now() - 120_000).toISOString() }));
}

test("runState: a run not yet handed to a driver reads live for the launch grace, then dead", () => {
  const w = world();
  const runDir = startRun(w);
  assert.equal(runState(runDir), "live");
  writeFileSync(join(runDir, "driver.log"), "");
  assert.equal(runState(runDir), "dead");
  rmSync(join(runDir, "driver.log"));
  backdate(runDir);
  assert.equal(runState(runDir), "dead");
  done(w);
});

test("runState: a refused foreground start is dead at once, not live for the launch grace", () => {
  const w = world();
  const runDir = startRun(w);
  assert.equal(runState(runDir), "live");
  appendDriverEvent(runDir, driverEvent("refused", { reason: "free disk below the floor" }));
  assert.equal(runState(runDir), "dead");
  done(w);
});

test("runState: live, done, stopped, blocked, dead", () => {
  const w = world();
  const dead = startRun(w);
  backdate(dead);
  assert.equal(runState(dead), "dead");

  const exitedPid = spawnSync("true").pid;
  writeFileSync(join(dead, "driver.pid"), `${exitedPid}\n`);
  assert.equal(runState(dead), "dead");

  writeFileSync(join(dead, "driver.pid"), `${process.pid}\n`);
  writeFileSync(join(dead, "DONE"), "");
  assert.equal(runState(dead), "live");
  rmSync(join(dead, "driver.pid"));
  assert.equal(runState(dead), "done");

  const stopped = startRun(w);
  writeFileSync(join(stopped, "STOP"), "");
  assert.equal(runState(stopped), "stopped");

  const blocked = startRun(w);
  writeFileSync(join(blocked, "gen-1.torch.md"), "# g\n\n## Next   BLOCKED: which?\n");
  assert.equal(runState(blocked), "blocked");
  writeFileSync(join(blocked, "gen-1.triage"), "");
  assert.equal(runState(blocked), "blocked");
  writeFileSync(join(blocked, "gen-1.torch.md"), "# g\n\n## Next   BLOCKED: which?\nAnswer: this\n");
  assert.equal(runState(blocked), "live");
  backdate(blocked);
  assert.equal(runState(blocked), "dead");
  done(w);
});

function plantRun(slug, run, cwd, raw) {
  const dir = join(chainRoot(), slug, run);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run.json"), raw ?? JSON.stringify({ goal: `goal ${run}`, check: null, cwd, started: "2026-01-01T00:00:00Z", budgets: {} }));
  return dir;
}

test("listRuns is newest first, this repo's slug only unless all, and skips dirs without a readable run.json", () => {
  const w = world();
  const slug = repoSlug(w.proj);
  plantRun(slug, "20260101-000000", w.proj);
  plantRun(slug, "20260301-000000", w.proj);
  plantRun(slug, "20260301-000000-2", w.proj);
  plantRun(slug, "20260201-000000", w.proj, "{not json");
  mkdirSync(join(chainRoot(), slug, "20260401-000000"), { recursive: true });
  plantRun("other", "20260315-000000", w.proj);
  assert.deepEqual(listRuns({ cwd: w.proj }).map((r) => r.run), ["20260301-000000-2", "20260301-000000", "20260101-000000"]);
  assert.deepEqual(listRuns({ cwd: w.proj, all: true }).map((r) => `${r.slug}/${r.run}`), [
    "other/20260315-000000", `${slug}/20260301-000000-2`, `${slug}/20260301-000000`, `${slug}/20260101-000000`,
  ]);
  assert.deepEqual(listRuns({ cwd: join(w.base, "nowhere") }), []);
  done(w);
});

test("clearRun marks every non-live run CLEARED and drops the stashes that name it; listRuns omits cleared runs", () => {
  const w = world();
  const dead = startRun(w);
  backdate(dead);
  const stopped = startRun(w);
  writeFileSync(join(stopped, "STOP"), "");
  const blocked = startRun(w);
  writeFileSync(join(blocked, "gen-1.torch.md"), "# g\n\n## Next   BLOCKED: which?\n");
  const finished = startRun(w);
  writeFileSync(join(finished, "DONE"), "");
  const live = startRun(w);
  writeFileSync(join(live, "driver.pid"), `${process.pid}\n`);
  const runKey = (dir) => `${basename(dirname(dir))}/${basename(dir)}`;
  writeStash(w.proj, { name: "chain-done-thing", title: "chain done: thing", body: "# done\n", run: runKey(finished) });
  writeStash(w.proj, { name: "unrelated", title: "unrelated", body: "# other\n" });
  const before = listRuns({ cwd: w.proj }).length;

  assert.throws(() => clearRun(live), /cannot clear a live run/);
  assert.equal(existsSync(join(live, "CLEARED")), false);
  for (const dir of [dead, stopped, blocked, finished]) {
    clearRun(dir);
    assert.match(readFileSync(join(dir, "CLEARED"), "utf8"), /^\d{4}-\d\d-\d\dT[\d:.]+Z\n$/);
  }
  assert.ok(existsSync(join(blocked, "gen-1.torch.md")));
  assert.deepEqual(listStashes(w.proj).map((s) => s.name), ["unrelated"]);
  const left = listRuns({ cwd: w.proj }).map((r) => r.run);
  assert.equal(left.length, before - 4);
  assert.deepEqual(left, [basename(live)]);
  done(w);
});

test("clearRun drops the stashes first: a drop that fails leaves the run uncleared", () => {
  const w = world();
  const dir = startRun(w);
  backdate(dir);
  let seen;
  assert.throws(() => clearRun(dir, { dropStashes: (key) => { seen = key; throw new Error("write failed"); } }), /write failed/);
  assert.equal(existsSync(join(dir, "CLEARED")), false);
  assert.equal(seen, `${basename(dirname(dir))}/${basename(dir)}`);
  clearRun(dir);
  assert.ok(existsSync(join(dir, "CLEARED")));
  done(w);
});

test("clearRun with the run's cwd deleted still drops every stash tagged with the run key, leaves untagged ones, and writes CLEARED", () => {
  const w = world();
  const dir = startRun(w);
  backdate(dir);
  const key = `${basename(dirname(dir))}/${basename(dir)}`;
  const tagged = [
    writeStash(w.proj, { name: "chain-done-own-folder", title: "chain done: own folder", body: "# own\n", run: key }),
    writeStash(w.proj, { name: "chain-done-other-folder", title: "chain done: other folder", body: "# other\n", run: key, dir: join(savedRoot(), "other-proj") }),
  ];
  const untagged = writeStash(w.proj, { name: "unrelated", title: "unrelated", body: "# unrelated\n" });
  rmSync(w.proj, { recursive: true, force: true });
  clearRun(dir);
  assert.ok(existsSync(join(dir, "CLEARED")));
  assert.deepEqual(tagged.map((abs) => existsSync(abs)), [false, false]);
  assert.ok(existsSync(untagged));
  done(w);
});

test("runSummary reports the run, marks, pids, cost and cut", () => {
  const w = world();
  const runDir = fixtureRun(w);
  writeFileSync(join(runDir, "STOP"), "");
  writeFileSync(join(runDir, "driver.pid"), `${process.pid}\n`);
  writeFileSync(join(runDir, "child.pid"), "999999999\n");
  const s = runSummary(runDir);
  assert.equal(s.slug, repoSlug(w.proj));
  assert.equal(s.run, runDir.split("/").at(-1));
  assert.equal(s.dir, runDir);
  assert.equal(s.goal, "Done when: the thing exists");
  assert.equal(s.cwd, w.proj);
  assert.equal(s.state, "live");
  assert.equal(s.generations, 1);
  assert.equal(s.latestGen, 1);
  assert.equal(s.cost, 0.5);
  assert.deepEqual(s.marks, { stop: true, done: false, answer: false, closed: false });
  assert.equal(s.driverPid, process.pid);
  assert.equal(s.driverAlive, true);
  assert.equal(s.childPid, 999999999);
  assert.equal(s.childAlive, false);
  assert.equal(typeof s.cut, "number");
  assert.equal(readDriverPid(runDir), process.pid);
  done(w);
});

test("liveSnapshot describes the newest generation: open tool, last said, tokens, retries, rate limit", () => {
  const w = world();
  const runDir = fixtureRun(w);
  assert.equal(liveSnapshot(startRun(w)), null);
  writeFileSync(join(runDir, "child.pid"), `${process.pid}\n`);
  const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
  const live = liveSnapshot(runDir);
  assert.equal(live.n, 1);
  assert.equal(live.attempt, 2);
  assert.equal(live.retries, 1);
  assert.equal(live.sessionId, SESSION_B);
  assert.equal(live.name, generationName(runDir, 1));
  assert.equal(live.pid, process.pid);
  assert.equal(live.alive, true);
  assert.equal(live.contextTokens, 3330);
  assert.equal(live.turns, 4);
  assert.equal(live.startedAt, at(100));
  assert.ok(live.elapsedMs > 5_000);
  assert.equal(live.wallClockMs, run.budgets.gen_wall_clock_hours * 3600_000);
  assert.deepEqual(live.lastSaid, ["second attempt starts", "sidechain chatter", "reading the file"]);
  assert.deepEqual(live.currentTool, { name: "Read", summary: "/x/y.txt" });
  assert.equal(live.rateLimited, false);
  assert.equal(live.cost, 0.5);
  assert.deepEqual(live.tokens, { cacheRead: 5000, cacheCreate: 500, output: 16 });

  rmSync(join(runDir, "child.pid"));
  const finished = liveSnapshot(runDir);
  assert.equal(finished.alive, false);
  assert.equal(finished.elapsedMs, 5_000);
  done(w);
});

test("liveSnapshot currentTool: none once the result lands, and the summary is clipped to 120 chars", () => {
  const w = world();
  const runDir = startRun(w);
  const long = "x".repeat(300);
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([
    init(SESSION_A, 0),
    turn("m1", 1, [toolUse("t1", "Grep", { pattern: long })], usage(1, 1, 1)),
    turn("m2", 2, [toolUse("t2", "Weird", { a: 1 })], usage(1, 1, 1)),
  ]));
  assert.deepEqual(liveSnapshot(runDir).currentTool, { name: "Weird", summary: '{"a":1}' });
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([init(SESSION_A, 0), turn("m1", 1, [toolUse("t1", "Grep", { pattern: long })], usage(1, 1, 1))]));
  assert.equal(liveSnapshot(runDir).currentTool.summary, "x".repeat(120));
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([init(SESSION_A, 0), turn("m1", 1, [toolUse("t1", "Grep", { pattern: long })], usage(1, 1, 1)), toolResult("t1", 2)]));
  assert.equal(liveSnapshot(runDir).currentTool, null);
  done(w);
});

test("runChain writes driver.pid while the loop runs and removes it on every return path", async () => {
  const w = world();
  const runDir = startRun(w);
  const seen = join(w.fake, "seen-driver-pid");
  call(w, 1, { sh: `cp '${join(runDir, "driver.pid")}' '${seen}'\ntouch '${join(runDir, "DONE")}'` });
  const h = harness();
  assert.equal(existsSync(join(runDir, "driver.pid")), false);
  assert.equal((await runChain(runDir, { ...h.opts, cut: 5000 })).outcome, "done");
  assert.equal(readFileSync(seen, "utf8").trim(), String(process.pid));
  assert.equal(existsSync(join(runDir, "driver.pid")), false);

  const unanswered = startRun(w, { torch: "# g\n\n## Next   BLOCKED: which?" });
  writeFileSync(join(unanswered, "gen-1.triage"), "");
  assert.equal((await runChain(unanswered, h.opts)).outcome, "refused");
  assert.equal(existsSync(join(unanswered, "driver.pid")), false);

  const stopped = startRun(w);
  writeFileSync(join(stopped, "STOP"), "");
  assert.equal((await runChain(stopped, h.opts)).outcome, "refused");
  assert.equal(existsSync(join(stopped, "driver.pid")), false);
  done(w);
});

test("CLI: status shows the driver and the live attempt's last lines through the shared read model", () => {
  const w = world();
  const runDir = fixtureRun(w);
  writeFileSync(join(runDir, "driver.pid"), `${spawnSync("true").pid}\n`);
  const status = chain(w, ["status", runDir]);
  assert.match(status, /generations 1 \(latest gen-1\.jsonl\) · torches 1/);
  assert.match(status, /cost {8}\$0\.50/);
  assert.match(status, /live {8}no · driver pid \d+ dead/);
  assert.match(status, /last assistant lines of gen-1\.jsonl:\n {2}second attempt starts\n {2}sidechain chatter\n {2}reading the file\n$/);
  done(w);
});

const writeTorches = (runDir, bodies) => bodies.forEach((b, i) => writeFileSync(join(runDir, `gen-${i + 1}.torch.md`), b + "\n"));
const MOVED_NONE = "# g\n\n## Moved  none\n## Next   go";
const MOVED_SOME = "# g\n\n## Moved  fixed the parser, tests/p.test.mjs\n## Next   go";

test("Moved parses inline or under the heading; none in any dress is a stall, legacy torches are not", () => {
  assert.equal(isStalledTorch("# g\n\n## Moved  none\n## Next   go"), true);
  assert.equal(isStalledTorch("# g\n\n## Moved\n\n`None`.\n## Next   go"), true);
  assert.equal(isStalledTorch("# g\n\n## Moved  NONE\n"), true);
  assert.equal(isStalledTorch("# g\n\n## Moved\nnone\n"), true);
  assert.equal(isStalledTorch(MOVED_SOME), false);
  assert.equal(isStalledTorch("# g\n\n## Moved\nclause 2 advanced: see gen-4.jsonl\n## Next   go"), false);
  assert.equal(isStalledTorch("# g\n\n## Next   go\n## Where  /proj"), false);
  assert.equal(isStalledTorch("# g\n\n## Moved\n## Next   none\n"), false);
  assert.equal(isStalledTorch("# g\n\n## Moved  none — parser still failing\n## Next   go"), false);
});

test("stall count is the consecutive stalled torches ending at the newest, and a moved or legacy torch breaks it", () => {
  const w = world();
  const runDir = startRun(w);
  writeTorches(runDir, [MOVED_NONE, MOVED_NONE, MOVED_SOME, MOVED_NONE, MOVED_NONE, MOVED_NONE]);
  assert.deepEqual(stallCounts(runDir, 7), { stalled: 3, sinceReview: 3 });
  assert.deepEqual(stallCounts(runDir, 3), { stalled: 2, sinceReview: 2 });
  assert.deepEqual(stallCounts(runDir, 4), { stalled: 0, sinceReview: 0 });
  writeTorches(runDir, [MOVED_NONE, MOVED_NONE, "# g\n\n## Next   legacy"]);
  assert.deepEqual(stallCounts(runDir, 4), { stalled: 0, sinceReview: 0 });
  done(w);
});

test("a review marker restarts the review count but not the stall count", () => {
  const w = world();
  const runDir = startRun(w);
  writeTorches(runDir, [MOVED_NONE, MOVED_NONE, MOVED_NONE, MOVED_NONE]);
  writeFileSync(join(runDir, "gen-3.review"), "");
  assert.deepEqual(stallCounts(runDir, 5), { stalled: 4, sinceReview: 1 });
  assert.deepEqual(stallCounts(runDir, 4), { stalled: 3, sinceReview: 0 });
  assert.deepEqual(stallCounts(runDir, 3), { stalled: 2, sinceReview: 2 });
  writeTorches(runDir, [MOVED_NONE, MOVED_NONE, MOVED_NONE, MOVED_NONE, MOVED_SOME]);
  assert.deepEqual(stallCounts(runDir, 6), { stalled: 0, sinceReview: 0 });
  done(w);
});

test("the review block follows the condition, inline and in the pointer fallback, and survives a check failure", () => {
  const base = { goal: "Done when: ok", runDir: "/r", n: 4, torchPath: "/r/gen-3.torch.md", reviewStalledGens: 3 };
  const block = /Review generation: no Done-when clause has moved for 3 generations\. Before any other work, run the check of every belief in the torch, re-read the issue notes and the raw evidence the torch points at, and attack the premise chain behind Next \(adversarial-review skill\)\. Then keep Next \(keeping it with nothing moved ends the chain\), rewrite it, or, only if the answer blocks a Done-when clause and no other clause can move, end with a BLOCKED: Next quoting that clause and naming the question\./;
  const inline = buildPrompt({ ...base, torch: "# g\n\n## Next   go" });
  assert.match(inline, /^\/goal Done when: ok\.[^]*BLOCKED: quoting a Done-when clause that waits on a decision only the user can make, when no other clause can move without it\.\nA Next line starting CLOSED: <reason> instead ends the chain: the Done-when condition can never hold\.\n\nReview generation/);
  assert.match(inline, block);
  assert.match(inline, /question\.\n\n# g\n\n## Next {3}go$/);
  const pointer = buildPrompt({ ...base, torch: "x".repeat(3900) });
  assert.match(pointer, block);
  assert.match(pointer, /question\.\n\nYour torch is the file \/r\/gen-3\.torch\.md/);
  const failed = buildPrompt({ ...base, torch: "x".repeat(3900), checkFailure: { code: 2, output: "boom" } });
  assert.match(failed, block);
  assert.match(failed, /completion check exited 2/);
  const nearLimit = buildPrompt({ ...base, torch: "x".repeat(3300) });
  assert.match(nearLimit, block);
  for (const p of [inline, pointer, failed, nearLimit]) assert.ok(p.length - "/goal ".length < 4000);
  assert.doesNotMatch(buildPrompt({ ...base, reviewStalledGens: 0, torch: "# g" }), /Review generation/);
});

test("a stalled chain reviews after stall_review_gens, marks the run dir, and the review does not count toward the stop at three stalled generations", async () => {
  const w = world();
  const runDir = startRun(w);
  for (const k of [1, 2, 3, 4, 5]) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), MOVED_NONE.replace("go", `go ${k}`)), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, h.opts), { outcome: "stalled", generations: 4 });
  const reviewed = [1, 2, 3, 4].map((k) => /Review generation/.test(promptOf(w, k)));
  assert.deepEqual(reviewed, [false, false, true, false]);
  assert.match(promptOf(w, 3), /no Done-when clause has moved for 2 generations/);
  assert.ok(existsSync(join(runDir, "gen-3.review")));
  assert.ok(h.logs.some((l) => /generation 3 is a review generation: no Done-when clause moved for 2 generations/.test(l)));
  done(w);
});

test("a legacy torch with no Moved section never triggers a review or a stall notice", async () => {
  const w = world();
  const runDir = startRun(w);
  for (const k of [1, 2, 3, 4]) call(w, k, { sh: heredoc(join(runDir, `gen-${k}.torch.md`), `# g\n\n## Next   go ${k}`), out: [result(0.1)] });
  call(w, 5, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const h = harness();
  await runChain(runDir, h.opts);
  for (const k of [1, 2, 3, 4, 5]) assert.doesNotMatch(promptOf(w, k), /Review generation/);
  assert.equal(h.tells.filter((t) => /chain stalled/.test(t)).length, 0);
  done(w);
});

test("a restarted driver keeps a generation it already marked as a review", async () => {
  const w = world();
  const runDir = startRun(w);
  writeTorches(runDir, [MOVED_NONE, MOVED_NONE]);
  writeFileSync(join(runDir, "gen-3.review"), "");
  call(w, 1, { sh: `touch '${join(runDir, "DONE")}'`, out: [result(0.1)] });
  const h = harness();
  await runChain(runDir, h.opts);
  assert.match(promptOf(w, 1), /Review generation: no Done-when clause has moved for 2 generations/);
  done(w);
});

test("the parking line and the gather line both name the parked-questions heading, and the gather runs before DONE", () => {
  const lines = contractText("/r").split("\n");
  const parking = lines.find((l) => l.startsWith("- No human reads this session"));
  const gather = lines.find((l) => l.startsWith("- When the Done-when condition holds"));
  assert.ok(parking.includes("`## Open questions (not blocking)`"));
  assert.ok(gather.includes("`## Open questions (not blocking)`"));
  assert.ok(gather.includes("`/r/notes/pending.md`"));
  assert.ok(gather.indexOf("pending.md") < gather.indexOf("Write an empty file named DONE"));
  assert.doesNotMatch(contractText("/r"), /\$\{/);
});

test("the contract carries the belief, check-one, null-result and Moved rules", () => {
  const text = contractText("/r");
  assert.match(text, /^- Every inference the work rests on goes in the torch's `## Beliefs`, never in `## Where`, one line each: `- \[id·N\] claim — evidence: <pointer> — check: `<one command>` → <result that keeps it true>`\./m);
  assert.match(text, /^- Before acting on Next, run the check of the one belief Next rests on, unless its N is 0 or 1\./m);
  assert.match(text, /^- A null result \(0 hits, no change\)/m);
  assert.match(text, /^- Every torch has `## Moved`: the Done-when clause this generation advanced, with a pointer to the evidence, or `none`\.$/m);
  assert.match(text, /^- Hand off at a work boundary, not only at the cut: once a chunk of work has moved a Done-when clause/m);
  assert.match(text, /such as carrying out a plan, spec or code this context already read\. Below the cut, the chain hook refuses a torch whose `## Moved` is `none` unless its Next is `BLOCKED:`\.$/m);
  assert.doesNotMatch(text, /GPU/);
  assert.ok(text.endsWith("\n"));
});

test("the contract's finish-fast rule sits immediately before the hand-off rule", () => {
  const lines = contractText("/r").split("\n");
  const finishFast = lines.findIndex((line) => line.startsWith("- Finish fast:"));
  assert.equal(lines[finishFast], "- Finish fast: beyond what this contract requires, do the least work that genuinely meets the Done-when condition. A hand-off at a work boundary is not extra work.");
  assert.ok(lines[finishFast + 1].startsWith("- Hand off at a work boundary, not only at the cut:"));
});

let toolUseCounter = 0;
const fileToolUse = (name, input, timestamp, parent = null, id = `tu-${++toolUseCounter}`) => ({
  type: "assistant", timestamp, parent_tool_use_id: parent, message: { content: [{ type: "tool_use", id, name, input }] },
});
const assetToolResult = (id, isError) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "out", ...(isError && { is_error: true }) }] } });
const fileCall = (name, input, timestamp, parent = null) => {
  const use = fileToolUse(name, input, timestamp, parent);
  return [use, assetToolResult(use.message.content[0].id)];
};

test("runAssets indexes every file the file tools touched, per path, with counts, gens, kind and recency order", () => {
  const w = world();
  const runDir = startRun(w);
  const here = join(w.base, "files");
  mkdirSync(here);
  const [app, shot, gone, doc] = ["app.php", "shot.png", "gone.json", "README.md"].map((f) => join(here, f));
  writeFileSync(app, "<?php\n");
  writeFileSync(shot, "png");
  writeFileSync(doc, "# doc");
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl([
    ...fileCall("Read", { file_path: app }, at(1)),
    ...fileCall("Edit", { file_path: app }, at(2)),
    ...fileCall("Write", { file_path: gone, content: "{}" }, at(3)),
    ...fileCall("Bash", { command: `cat ${doc}` }, at(4)),
    ...fileCall("Grep", { pattern: "x", path: doc }, at(4)),
    ...fileCall("Read", { file_path: "relative/path.js" }, at(4)),
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "unrelated", content: '"tool_use" appears in this result' }] } },
  ]));
  writeFileSync(join(runDir, "gen-2.jsonl"), jsonl([
    ...fileCall("MultiEdit", { file_path: app, edits: [] }, at(10)),
    ...fileCall("Read", { file_path: shot }, at(11), "toolu_parent"),
    ...fileCall("NotebookEdit", { notebook_path: join(here, "n.ipynb") }, at(12)),
    ...fileCall("Read", { file_path: doc }, undefined),
    ...fileCall("Read", { file_path: app }, at(13)),
  ]));
  const { assets } = runAssets(runDir);
  assert.deepEqual(assets.map((a) => a.path), [app, join(here, "n.ipynb"), shot, gone, doc]);
  const byPath = Object.fromEntries(assets.map((a) => [basename(a.path), a]));
  assert.deepEqual(byPath["app.php"], {
    path: app, kind: "code", actions: { read: 2, write: 0, edit: 2 }, gens: [1, 2], firstTs: at(1), lastTs: at(13), exists: true, size: 6,
  });
  assert.deepEqual(byPath["shot.png"], { path: shot, kind: "image", actions: { read: 1, write: 0, edit: 0 }, gens: [2], firstTs: at(11), lastTs: at(11), exists: true, size: 3 });
  assert.deepEqual(byPath["gone.json"], { path: gone, kind: "data", actions: { read: 0, write: 1, edit: 0 }, gens: [1], firstTs: at(3), lastTs: at(3), exists: false, size: null });
  assert.deepEqual(byPath["n.ipynb"].actions, { read: 0, write: 0, edit: 1 });
  assert.equal(byPath["n.ipynb"].kind, "other");
  assert.deepEqual(byPath["README.md"], { path: doc, kind: "doc", actions: { read: 1, write: 0, edit: 0 }, gens: [2], firstTs: null, lastTs: null, exists: true, size: 5 });
  done(w);
});

test("runAssets picks up a live log's appended lines and survives a partial last line", () => {
  const w = world();
  const runDir = startRun(w);
  const file = join(runDir, "gen-1.jsonl");
  const target = join(w.base, "live.js");
  writeFileSync(file, jsonl(fileCall("Read", { file_path: target }, at(1))));
  assert.equal(runAssets(runDir).assets[0].actions.read, 1);
  const next = jsonl(fileCall("Edit", { file_path: target }, at(2))).trimEnd();
  appendFileSync(file, next.slice(0, 20));
  assert.deepEqual(runAssets(runDir).assets[0].actions, { read: 1, write: 0, edit: 0 });
  appendFileSync(file, next.slice(20) + "\n");
  assert.deepEqual(runAssets(runDir).assets[0].actions, { read: 1, write: 0, edit: 1 });
  assert.equal(runAssets(runDir).assets[0].lastTs, at(2));
  writeFileSync(file, jsonl(fileCall("Write", { file_path: target }, at(3))));
  assert.deepEqual(runAssets(runDir).assets[0].actions, { read: 0, write: 1, edit: 0 });
  done(w);
});

test("readRunAsset serves only indexed paths: text capped at 1MB, images as base64, binary and missing files without content", () => {
  const w = world();
  const runDir = startRun(w);
  const here = join(w.base, "files");
  mkdirSync(here);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
  const files = {
    "a.md": "# hello\n", "big.txt": "x".repeat((1 << 20) + 5), "shot.png": png, "doc.pdf": Buffer.from("%PDF-1.4\0\0"), "plain.pdf": Buffer.from("%PDF-1.4 no nul bytes"), "blob.bin": Buffer.from([1, 0, 2]), "huge.jpg": Buffer.alloc((15 << 20) + 1),
  };
  for (const [name, body] of Object.entries(files)) writeFileSync(join(here, name), body);
  const secret = join(w.base, "secret.txt");
  writeFileSync(secret, "secret");
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl(
    [...Object.keys(files), "missing.js"].flatMap((name, i) => fileCall("Read", { file_path: join(here, name) }, at(i))),
  ));

  assert.deepEqual(readRunAsset(runDir, join(here, "a.md")), { path: join(here, "a.md"), kind: "doc", exists: true, size: 8, mediaType: "text/plain", truncated: false, text: "# hello\n" });
  const big = readRunAsset(runDir, join(here, "big.txt"));
  assert.equal(big.text.length, 1 << 20);
  assert.equal(big.truncated, true);
  assert.equal(big.size, (1 << 20) + 5);
  const shot = readRunAsset(runDir, join(here, "shot.png"));
  assert.deepEqual([shot.kind, shot.mediaType, shot.base64, shot.truncated, shot.text], ["image", "image/png", png.toString("base64"), false, undefined]);
  const huge = readRunAsset(runDir, join(here, "huge.jpg"));
  assert.deepEqual([huge.mediaType, huge.truncated, "base64" in huge, "text" in huge], ["image/jpeg", true, false, false]);
  const pdf = readRunAsset(runDir, join(here, "doc.pdf"));
  assert.deepEqual([pdf.mediaType, pdf.truncated, "text" in pdf, "base64" in pdf], ["application/pdf", false, false, false]);
  const plainPdf = readRunAsset(runDir, join(here, "plain.pdf"));
  assert.deepEqual([plainPdf.mediaType, "text" in plainPdf, "base64" in plainPdf], ["application/pdf", false, false]);
  const blob = readRunAsset(runDir, join(here, "blob.bin"));
  assert.deepEqual([blob.kind, blob.mediaType, "text" in blob], ["other", "application/octet-stream", false]);
  assert.deepEqual(readRunAsset(runDir, join(here, "missing.js")), { path: join(here, "missing.js"), kind: "code", exists: false, size: null, mediaType: null, truncated: false });
  for (const bad of [secret, "/etc/passwd", join(here, "..", "secret.txt"), "a.md", "", undefined]) assert.equal(readRunAsset(runDir, bad), null, String(bad));
  done(w);
});

test("runAssets skips tool calls that errored or never got a result, and indexes a result that lands in a later chunk", () => {
  const w = world();
  const runDir = startRun(w);
  const file = join(runDir, "gen-1.jsonl");
  const [ok, denied, pending, later] = ["ok.md", "denied.md", "pending.md", "later.md"].map((f) => join(w.base, f));
  for (const f of [ok, denied, pending, later]) writeFileSync(f, "x");
  const okUse = fileToolUse("Read", { file_path: ok }, at(1));
  const deniedUse = fileToolUse("Read", { file_path: denied }, at(2));
  const pendingUse = fileToolUse("Read", { file_path: pending }, at(3));
  const laterUse = fileToolUse("Read", { file_path: later }, at(4));
  const idOf = (use) => use.message.content[0].id;
  writeFileSync(file, jsonl([okUse, assetToolResult(idOf(okUse)), deniedUse, assetToolResult(idOf(deniedUse), true), pendingUse, laterUse]));
  assert.deepEqual(runAssets(runDir).assets.map((a) => a.path), [ok]);
  assert.equal(readRunAsset(runDir, denied), null);
  assert.equal(readRunAsset(runDir, pending), null);
  assert.equal(readRunAsset(runDir, later), null);
  appendFileSync(file, jsonl([assetToolResult(idOf(laterUse))]));
  assert.deepEqual(runAssets(runDir).assets.map((a) => a.path), [later, ok]);
  assert.equal(readRunAsset(runDir, later).text, "x");
  assert.equal(readRunAsset(runDir, denied), null);
  done(w);
});

test("runAssets rescans a log that was replaced by a larger file", () => {
  const w = world();
  const runDir = startRun(w);
  const file = join(runDir, "gen-1.jsonl");
  const first = join(w.base, "first.md");
  const second = join(w.base, "second.md");
  writeFileSync(file, jsonl(fileCall("Read", { file_path: first }, at(1))));
  assert.deepEqual(runAssets(runDir).assets.map((a) => a.path), [first]);
  writeFileSync(file, jsonl([...fileCall("Write", { file_path: second }, at(2)), ...fileCall("Read", { file_path: second }, at(3)), ...fileCall("Read", { file_path: second }, at(4))]));
  const { assets } = runAssets(runDir);
  assert.deepEqual(assets.map((a) => [a.path, a.actions.read, a.actions.write]), [[second, 2, 1]]);
  done(w);
});

test("readRunAsset never splits a UTF-8 character at the 1MB cut", () => {
  const w = world();
  const runDir = startRun(w);
  const target = join(w.base, "wide.txt");
  writeFileSync(target, "a" + "\u00e9".repeat(1 << 20));
  writeFileSync(join(runDir, "gen-1.jsonl"), jsonl(fileCall("Read", { file_path: target }, at(1))));
  const { text, truncated } = readRunAsset(runDir, target);
  assert.equal(truncated, true);
  assert.doesNotMatch(text, /\ufffd/);
  assert.equal(Buffer.byteLength(text), (1 << 20) - 1);
  done(w);
});

test("cutThreshold falls back to prepare.cut_threshold_tokens, read by torch's layering, only when chain.cut is null", () => {
  const w = world();
  mkdirSync(join(w.proj, ".engram"), { recursive: true });
  writeFileSync(join(w.proj, ".engram", "config.json"), JSON.stringify({ prepare: { cut_threshold_tokens: 91000 } }));
  assert.equal(cutThreshold(w.proj), 200000);
  writeFileSync(join(w.proj, ".engram", "config.json"), JSON.stringify({ chain: { cut: null }, prepare: { cut_threshold_tokens: 91000 } }));
  assert.equal(cutThreshold(w.proj), 91000);
  done(w);
});
