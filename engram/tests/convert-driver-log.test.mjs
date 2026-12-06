// driver.log to driver.jsonl conversion tool tests. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readDriverEvents } from "../../chain/lib/chain-log.mjs";
import { runTranscript } from "../lib/transcript.mjs";
import { driverEvent } from "../../chain/lib/driver-events.mjs";
import { convertDriverLogs } from "../../chain/tools/convert-driver-log.mjs";
import { moveHandNotes } from "../../chain/tools/move-hand-notes.mjs";
import { writeRun } from "./public-helpers.mjs";

const TOOL = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "chain", "tools", "convert-driver-log.mjs");

const CHAIN_EVENTS = [
  ["2026-11-04T14:00:00.500Z", "dirty-tree", { cwd: "/work/repo" }],
  ["2026-11-04T14:00:01.000Z", "launch", { gen: 1, attempt: 1, from: 0, cut: 200000, model: "opus", effort: "medium" }],
  ["2026-11-04T14:30:00.000Z", "generation-ended", { gen: 1, attempt: 1, how: "timeout", found: "none", overcap: false, why: "ended without a hand-off", spent: 1.5 }],
  ["2026-11-04T14:30:01.000Z", "retrying", { gen: 1, attempt: 1, seconds: 30 }],
  ["2026-11-04T14:30:31.000Z", "launch", { gen: 1, attempt: 2, from: 0, cut: 200000, model: "sonnet", effort: null }],
  ["2026-11-04T14:40:00.000Z", "generation-ended", { gen: 1, attempt: 2, how: "exit", exit: 0, found: "torch", overcap: true, why: null, spent: 2.83 }],
  ["2026-11-04T14:40:05.000Z", "launch", { gen: 2, attempt: 1, from: 1, cut: 200000, model: "opus", effort: null }],
  ["2026-11-04T14:50:00.000Z", "generation-ended", { gen: 2, attempt: 1, how: "idle-killed", found: "done", overcap: false, why: null, spent: 0.4 }],
  ["2026-11-04T14:50:01.000Z", "done", { gen: 2, checked: true }],
  ["2026-11-04T14:50:02.000Z", "stopped", {}],
];

function sandbox() {
  const base = mkdtempSync(join(tmpdir(), "engram-convert-"));
  const cfg = join(base, "cfg");
  return { base, cfg, root: join(cfg, "chain"), cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

const legacyRun = (cfg, run, options = {}) => {
  const dir = writeRun(cfg, "app", run, { cwd: "/work", ...options });
  rmSync(join(dir, "driver.jsonl"));
  return dir;
};

test("a converted run reads and renders exactly like one the driver wrote as events", () => {
  const s = sandbox();
  const native = writeRun(s.cfg, "app", "native", { cwd: "/work", gens: 2, done: true, driver: CHAIN_EVENTS });
  const legacy = legacyRun(s.cfg, "legacy", { gens: 2, done: true, driver: CHAIN_EVENTS });
  assert.deepEqual(readDriverEvents(legacy), []);
  assert.equal(convertDriverLogs(s.root, { apply: true }).filter((r) => r.converted).length, 1);
  assert.deepEqual(readDriverEvents(legacy), readDriverEvents(native));

  const transcript = runTranscript(legacy, "/work");
  assert.deepEqual(transcript, runTranscript(native, "/work"));
  const [g1, g2] = [1, 2].map((n) => transcript.generations.find((g) => g.n === n));
  assert.equal(g1.startedAt, "2026-11-04T14:00:01.000Z");
  assert.equal(g1.endedAt, "2026-11-04T14:40:00.000Z");
  assert.ok(g1.outcome.some((o) => o.text === "generation 1 killed at the wall-clock cap; none (ended without a hand-off)"));
  assert.equal(g2.startedAt, "2026-11-04T14:40:05.000Z");
  assert.equal(g2.endedAt, "2026-11-04T14:50:01.000Z");
  assert.deepEqual(transcript.notes, [{ ts: "2026-11-04T14:50:02.000Z", text: "STOP present; exiting" }]);
  s.cleanup();
});

test("older wording converts as written: a launch line without model keeps no model, and its attempt reaches the lines after it", () => {
  const s = sandbox();
  const dir = legacyRun(s.cfg, "old");
  writeFileSync(join(dir, "driver.log"), [
    "2026-10-12T19:00:00.000Z generation 1 attempt 2: launching from gen-0.torch.md, cut 110000",
    "2026-10-12T19:10:00.000Z generation 1 exit 0; overcap (torch is 9/5 chars, over by 4; treated as ended without a hand-off); spent $1,234.50",
    "2026-10-12T19:10:01.000Z retrying generation 1 in 30s",
    "",
  ].join("\n"));
  convertDriverLogs(s.root, { apply: true });
  const [launch, ended, retrying] = readDriverEvents(dir);
  assert.deepEqual(launch, {
    ts: "2026-10-12T19:00:00.000Z", kind: "launch", gen: 1, attempt: 2, from: 0, cut: 110000,
    text: "generation 1 attempt 2: launching from gen-0.torch.md, cut 110000", display: "launching from gen-0.torch.md, cut 110000",
  });
  assert.equal(ended.attempt, 2);
  assert.equal(ended.spent, 1234.5);
  assert.equal(ended.found, "none");
  assert.equal(ended.display, "exit 0; overcap (torch is 9/5 chars, over by 4; treated as ended without a hand-off); spent $1,234.50");
  assert.equal(ended.textWithoutSpend, "generation 1 exit 0; overcap (torch is 9/5 chars, over by 4; treated as ended without a hand-off)");
  assert.equal(retrying.attempt, 2);
  assert.equal(runTranscript(dir, "/work").generations.find((g) => g.n === 1).startedAt, "2026-10-12T19:00:00.000Z");
  s.cleanup();
});

test("a stamped line that is no event stays only in driver.log and is no note until move-hand-notes moves it", () => {
  const s = sandbox();
  const dir = legacyRun(s.cfg, "noted");
  const launch = "2026-10-12T19:00:00.000Z generation 3 attempt 1: launching from gen-2.torch.md, cut 5, model opus, effort default";
  const stray = "2026-10-12T19:05:00.000Z driver 99 killed by session x after generation 3 exited";
  writeFileSync(join(dir, "driver.log"), `no stamp here\n${launch}\n${stray}\n`);
  const [result] = convertDriverLogs(s.root, { apply: true });
  assert.equal(result.events, 1);
  assert.deepEqual(result.unconverted, [stray]);
  assert.equal(readFileSync(join(dir, "driver.jsonl"), "utf8").trim().split("\n").length, 1);
  assert.deepEqual(readDriverEvents(dir).map((e) => [e.kind, e.gen, e.text]), [["launch", 3, launch.slice(25)]]);
  assert.equal(moveHandNotes(dir, { apply: true }).status, "wrote");
  assert.equal(readFileSync(join(dir, "hand-notes.log"), "utf8"), `${stray}\n`);
  assert.deepEqual(readDriverEvents(dir).map((e) => [e.kind, e.gen, e.text]), [
    ["launch", 3, launch.slice(25)],
    ["note", 3, "driver 99 killed by session x after generation 3 exited"],
  ]);
  s.cleanup();
});

test("a dry run lists runs and writes nothing; --apply writes, and driver.log is never modified", () => {
  const s = sandbox();
  const dir = legacyRun(s.cfg, "legacy", { driver: CHAIN_EVENTS });
  const logBefore = readFileSync(join(dir, "driver.log"));
  const dry = convertDriverLogs(s.root);
  assert.deepEqual(dry.map((r) => [r.runDir, r.events, r.converted]), [[dir, CHAIN_EVENTS.length, true]]);
  assert.equal(existsSync(join(dir, "driver.jsonl")), false);
  convertDriverLogs(s.root, { apply: true });
  assert.equal(readFileSync(join(dir, "driver.jsonl"), "utf8").trim().split("\n").length, CHAIN_EVENTS.length);
  assert.deepEqual(readFileSync(join(dir, "driver.log")), logBefore);
  s.cleanup();
});

test("a run that already has driver.jsonl is never overwritten, and a second apply converts nothing", () => {
  const s = sandbox();
  const had = writeRun(s.cfg, "app", "has-events", { cwd: "/work", driver: CHAIN_EVENTS });
  writeFileSync(join(had, "driver.jsonl"), "kept as is\n");
  const legacy = legacyRun(s.cfg, "legacy", { driver: CHAIN_EVENTS });
  assert.deepEqual(convertDriverLogs(s.root, { apply: true }).map((r) => r.runDir), [legacy]);
  assert.equal(readFileSync(join(had, "driver.jsonl"), "utf8"), "kept as is\n");
  assert.deepEqual(convertDriverLogs(s.root, { apply: true }), []);
  s.cleanup();
});

test("a run with no driver.log is skipped, and a driver.log with no event lines gets no driver.jsonl", () => {
  const s = sandbox();
  const bare = join(s.root, "app", "bare");
  mkdirSync(bare, { recursive: true });
  writeFileSync(join(bare, "run.json"), "{}");
  const prose = legacyRun(s.cfg, "prose");
  writeFileSync(join(prose, "driver.log"), "2026-10-12T19:00:00.000Z restarted by hand\n");
  assert.deepEqual(convertDriverLogs(s.root, { apply: true }).map((r) => [r.runDir, r.converted]), [[prose, false]]);
  assert.equal(existsSync(join(bare, "driver.jsonl")), false);
  assert.equal(existsSync(join(prose, "driver.jsonl")), false);
  assert.deepEqual(convertDriverLogs(join(s.base, "missing")), []);
  s.cleanup();
});

test("CLI: dry run by default, --apply writes, an unknown argument is refused", () => {
  const s = sandbox();
  const dir = legacyRun(s.cfg, "legacy", { driver: CHAIN_EVENTS });
  const run = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: s.cfg } });
  const dry = run();
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, new RegExp(`would write ${join(dir, "driver.jsonl")}: ${CHAIN_EVENTS.length} events`));
  assert.match(dry.stdout, /would convert 1 of 1 runs/);
  assert.equal(existsSync(join(dir, "driver.jsonl")), false);
  const applied = run("--apply");
  assert.match(applied.stdout, /converted 1 of 1 runs/);
  assert.equal(existsSync(join(dir, "driver.jsonl")), true);
  const refused = run("--aply");
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /unknown argument --aply/);
  s.cleanup();
});

const stamp = (n) => `2026-10-12T19:00:${String(n).padStart(2, "0")}.000Z`;
const logLines = (dir, lines) => writeFileSync(join(dir, "driver.log"), lines.map((text, i) => `${stamp(i)} ${text}\n`).join(""));

const HISTORICAL_WORDINGS = [
  ["generation 1 attempt 1: launching from gen-0.torch.md, cut 100", "launch"],
  ["generation 1 attempt 1: launching from gen-0.torch.md, cut 100, model opus, effort medium", "launch"],
  ["generation 1 exit 0; torch; spent $1.00", "generation-ended"],
  ["generation 1 exit 0; none (ended without a hand-off); spent $1.00", "generation-ended"],
  ["generation 1 exit 0; torch (over cap, by path); spent $1.00", "generation-ended"],
  ["generation 1 exit 0; overcap (torch is 9/5 chars, over by 4; treated as ended without a hand-off); spent $1.00", "generation-ended"],
  ["generation 1 killed at the wall-clock cap; overcap (torch is 9/5 chars, over by 4; treated as ended without a hand-off); spent $1.00", "generation-ended"],
  ["generation 1 idle after DONE and a result, SIGTERM; done; spent $1.00", "generation-ended"],
  ["generation 1 idle after a torch or DONE and a result, SIGTERM; overcap (torch is 9/5 chars, over by 4; treated as ended without a hand-off); spent $1.00", "generation-ended"],
  ["generation 1 launch error: spawn claude ENOENT; overcap (torch is 9/5 chars, over by 4; treated as ended without a hand-off); spent $0.00", "generation-ended"],
  ["generation 1 exit 143; stopped; spent $0.00", "generation-ended"],
  ["generation 1 exit 0; blocked; spent $0.00", "generation-ended"],
  ["generation 1 wrote DONE but the check exited 1; next generation gets the output", "check-failed"],
  ["generation 1 gave up after 4 attempts", "gave-up"],
  ["generation 1 DONE", "done"],
  ["generation 1 DONE; check passed", "done"],
  ["generation 1 BLOCKED; torch stashed, waiting for engram chain answer", "blocked"],
  ["generation 3 Next repeated gen-2's Next with Moved none, \"keep going\"; torch stashed, chain stopped (/runs/a)", "next-repeated"],
  ["generation 3 Next repeated gen-2's Next, \"keep going\"; torch stashed, chain stopped (/runs/a)", "next-repeated"],
  ["generation 4 is a review generation: no Done-when clause moved for 3 generations", "review-generation"],
  ["generation 2 is a triage generation for gen-1's block", "triage-generation"],
  ["generation 2 is a triage generation: gen-1 declared BLOCKED", "triage-generation"],
  ["retrying generation 1 in 30s", "retrying"],
  ["generation cap 12 reached; torch stashed, exiting", "capped"],
  ["STOP present; exiting", "stopped"],
  ["refused: STOP exists in /runs/a; remove it to resume", "refused"],
  ["generation pid 4242 from a dead driver is still running; SIGTERM, it will be retried from the last torch", "orphan-reaped"],
  ["warning: git tree at /work is dirty at run start", "dirty-tree"],
  ["leftover emulator processes (left alone): sim-a:96751", "leftover-processes"],
  ["leftover exclusive processes (left alone): sim-a:96751, sim-b:5", "leftover-processes"],
  ["fatal: not a git repository", "fatal"],
];

test("every wording the driver ever logged converts, and the text is kept as written", () => {
  const s = sandbox();
  const dir = legacyRun(s.cfg, "all");
  logLines(dir, HISTORICAL_WORDINGS.map(([text]) => text));
  const [result] = convertDriverLogs(s.root, { apply: true });
  assert.deepEqual(result.unconverted, []);
  const events = readDriverEvents(dir);
  assert.deepEqual(events.map((e) => [e.kind, e.text]), HISTORICAL_WORDINGS.map(([text, kind]) => [kind, text]));
  const field = (kind, n = 0) => events.filter((e) => e.kind === kind)[n];
  assert.equal(field("generation-ended", 3).found, "none");
  assert.equal(field("generation-ended", 3).why, "torch is 9/5 chars, over by 4; treated as ended without a hand-off");
  assert.deepEqual([field("generation-ended", 4).how, field("generation-ended", 4).found], ["timeout", "none"]);
  assert.equal(field("generation-ended", 5).how, "idle-killed");
  assert.equal(field("generation-ended", 6).how, "idle-killed");
  assert.deepEqual([field("generation-ended", 7).how, field("generation-ended", 7).error], ["launch-error", "spawn claude ENOENT"]);
  assert.deepEqual(field("next-repeated", 1).next, "keep going");
  assert.equal(field("triage-generation", 1).from, 1);
  assert.deepEqual(field("leftover-processes", 0).pids, ["sim-a:96751"]);
  s.cleanup();
});

test("a launch line that printed model undefined or null converts without a model, as a native event does", () => {
  const s = sandbox();
  const dir = legacyRun(s.cfg, "nomodel");
  logLines(dir, [
    "generation 1 attempt 1: launching from gen-0.torch.md, cut 5, model undefined, effort default",
    "generation 1 attempt 2: launching from gen-0.torch.md, cut 5, model null, effort medium",
  ]);
  convertDriverLogs(s.root, { apply: true });
  const [first, second] = readDriverEvents(dir);
  assert.equal("model" in first, false);
  assert.equal(first.effort, null);
  assert.equal("model" in second, false);
  assert.equal(second.effort, "medium");
  s.cleanup();
});

test("exit null and exit undefined convert to a null exit, not a string", () => {
  const s = sandbox();
  const dir = legacyRun(s.cfg, "nullexit");
  logLines(dir, ["generation 1 exit null; torch; spent $0.10", "generation 2 exit undefined; torch; spent $0.10", "generation 3 exit SIGTERM; torch; spent $0.10"]);
  convertDriverLogs(s.root, { apply: true });
  assert.deepEqual(readDriverEvents(dir).map((e) => e.exit), [null, null, "SIGTERM"]);
  s.cleanup();
});

test("an unreadable slug entry, a dangling driver.jsonl link and a failing write do not stop the other runs", () => {
  const s = sandbox();
  mkdirSync(s.root, { recursive: true });
  symlinkSync(join(s.base, "nowhere"), join(s.root, "broken-slug"));
  writeFileSync(join(s.root, "stray-file"), "");
  const linked = legacyRun(s.cfg, "linked", { driver: CHAIN_EVENTS });
  const target = join(s.base, "dangling-target");
  symlinkSync(target, join(linked, "driver.jsonl"));
  const locked = legacyRun(s.cfg, "locked", { driver: CHAIN_EVENTS });
  const unreadable = legacyRun(s.cfg, "unreadable", { driver: CHAIN_EVENTS });
  const fine = legacyRun(s.cfg, "zfine", { driver: CHAIN_EVENTS });
  chmodSync(locked, 0o555);
  chmodSync(join(unreadable, "driver.log"), 0o000);
  try {
    const results = convertDriverLogs(s.root, { apply: true });
    assert.deepEqual(results.map((r) => [r.runDir, r.converted, Boolean(r.error)]), [[locked, false, true], [unreadable, false, true], [fine, true, false]]);
    assert.equal(existsSync(target), false);
    assert.equal(existsSync(join(fine, "driver.jsonl")), true);
    rmSync(join(fine, "driver.jsonl"));
    const run = spawnSync(process.execPath, [TOOL, "--apply"], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: s.cfg } });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /failed .*locked/);
    assert.match(run.stdout, /converted 1 of 3 runs with driver.log and no driver.jsonl, 2 failed/);
  } finally {
    chmodSync(locked, 0o755);
    chmodSync(join(unreadable, "driver.log"), 0o644);
    s.cleanup();
  }
});

test("CLI: runs when invoked through a symlinked path", () => {
  const s = sandbox();
  legacyRun(s.cfg, "legacy", { driver: CHAIN_EVENTS });
  const link = join(s.base, "convert-link.mjs");
  symlinkSync(TOOL, link);
  const run = spawnSync(process.execPath, [link], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: s.cfg } });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /would convert 1 of 1 runs/);
  s.cleanup();
});

test("a multi-line event message keeps its following lines, matches a native event, and is not doubled as notes", () => {
  const s = sandbox();
  const native = writeRun(s.cfg, "app", "native", { cwd: "/work", driver: CHAIN_EVENTS });
  const legacy = legacyRun(s.cfg, "legacy", { driver: CHAIN_EVENTS });
  const events = [
    driverEvent("launch", { gen: 1, attempt: 1, from: 0, cut: 5, model: "opus", effort: null }, stamp(0)),
    driverEvent("generation-ended", { gen: 1, attempt: 1, how: "launch-error", error: "spawn failed\nsecond line of the error", found: "none", overcap: false, why: "ended without a hand-off", spent: 0 }, stamp(1)),
    driverEvent("fatal", { message: "Command failed: git status\nfatal: not a git repository" }, stamp(2)),
    driverEvent("refused", { reason: "one\ntwo\nthree" }, stamp(3)),
  ];
  for (const dir of [native, legacy]) writeFileSync(join(dir, "driver.log"), events.map((e) => `${e.ts} ${e.text}\n`).join(""));
  rmSync(join(native, "driver.jsonl"));
  writeFileSync(join(native, "driver.jsonl"), events.map((e) => `${JSON.stringify(e)}\n`).join(""));
  const [result] = convertDriverLogs(s.root, { apply: true });
  assert.deepEqual(result.unconverted, []);
  assert.deepEqual(readDriverEvents(legacy), readDriverEvents(native));
  assert.equal(readDriverEvents(legacy)[2].message, "Command failed: git status\nfatal: not a git repository");
  s.cleanup();
});

test("a line with no stamp after a one-line event does not stop that event converting", () => {
  const s = sandbox();
  const dir = legacyRun(s.cfg, "junk");
  writeFileSync(join(dir, "driver.log"), `${stamp(0)} generation 1 DONE\nsome unstamped junk\n\n${stamp(2)} STOP present; exiting\n`);
  const [result] = convertDriverLogs(s.root, { apply: true });
  assert.deepEqual([result.events, result.unconverted], [2, []]);
  assert.equal(readDriverEvents(dir)[0].text, "generation 1 DONE");
  s.cleanup();
});

test("a stamp followed by two spaces or a tab is not converted, and move-hand-notes then shows it once as a note", () => {
  const s = sandbox();
  const dir = legacyRun(s.cfg, "spaced");
  const doubled = `${stamp(1)}  generation 1 DONE`;
  const tabbed = `${stamp(2)}\tgeneration 1 DONE`;
  writeFileSync(join(dir, "driver.log"), `${stamp(0)} generation 1 attempt 1: launching from gen-0.torch.md, cut 5\n${doubled}\n${tabbed}\n`);
  const [result] = convertDriverLogs(s.root, { apply: true });
  assert.deepEqual(result.unconverted, [doubled, tabbed]);
  assert.deepEqual(readDriverEvents(dir).map((e) => e.kind), ["launch"]);
  assert.equal(moveHandNotes(dir, { apply: true }).notes, 2);
  assert.deepEqual(readDriverEvents(dir).map((e) => [e.kind, e.text]), [
    ["launch", "generation 1 attempt 1: launching from gen-0.torch.md, cut 5"],
    ["note", "generation 1 DONE"],
    ["note", "generation 1 DONE"],
  ]);
  s.cleanup();
});
