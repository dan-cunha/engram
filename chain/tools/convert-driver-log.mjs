#!/usr/bin/env node
import { existsSync, lstatSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { driverEvent } from "../lib/driver-events.mjs";
import { chainRoot, driverLogPath, driverEventsPath } from "../lib/run-layout.mjs";

const STAMPED_LINE = /^(\d{4}-\d\d-\d\dT\S+)\s+(.*)$/;
const SPEND_CLAUSE = /;\s*spent \$[\d.,]+$/;
const ENDING = "(?:exit (\\S+)|(killed at the wall-clock cap)|(idle after (?:a torch or )?DONE and a result, SIGTERM)|launch error: (.+))";
const FOUND = "(stopped|blocked|done|torch|none|overcap)( \\(over cap, by path\\))?(?: \\((.+?)\\))?";

const int = Number;
const spentOf = (s) => Number(s.replace(/,/g, ""));
const exitOf = (s) => (/^\d+$/.test(s) ? Number(s) : /^(null|undefined)$/.test(s) ? null : s);
const effortOf = (s) => (/^(default|null|undefined)$/.test(s) ? null : s);

function launchFields(m) {
  const hasSettings = m[6] !== undefined;
  const hasModel = hasSettings && !/^(null|undefined)$/.test(m[5]);
  return { gen: int(m[1]), attempt: int(m[2]), from: int(m[3]), cut: int(m[4]), ...(hasModel && { model: m[5] }), ...(hasSettings && { effort: effortOf(m[6]) }) };
}

function endedFields(m, attempt) {
  const how = m[2] !== undefined ? "exit" : m[3] ? "timeout" : m[4] ? "idle-killed" : "launch-error";
  const oldOvercapKind = m[6] === "overcap";
  return {
    gen: int(m[1]), attempt, how,
    ...(how === "exit" && { exit: exitOf(m[2]) }),
    ...(how === "launch-error" && { error: m[5] }),
    found: oldOvercapKind ? "none" : m[6], overcap: Boolean(m[7]), why: m[8] ?? null, spent: spentOf(m[9]),
  };
}

const LINES = [
  [/^generation (\d+) attempt (\d+): launching from gen-(\d+)\.torch\.md, cut (\d+)(?:, model (\S+), effort (\S+))?$/s, "launch", launchFields],
  [new RegExp(`^generation (\\d+) ${ENDING}; ${FOUND}; spent \\$([\\d.,]+)$`, "s"), "generation-ended", (m, attempts) => endedFields(m, attempts.get(int(m[1])) ?? null)],
  [/^generation (\d+) wrote DONE but the check exited (\d+); next generation gets the output$/s, "check-failed", (m) => ({ gen: int(m[1]), code: int(m[2]) })],
  [/^generation (\d+) gave up after (\d+) attempts$/s, "gave-up", (m) => ({ gen: int(m[1]), attempts: int(m[2]) })],
  [/^generation (\d+) DONE(; check passed)?$/s, "done", (m) => ({ gen: int(m[1]), checked: Boolean(m[2]) })],
  [/^generation (\d+) BLOCKED; torch stashed, waiting for engram chain answer$/s, "blocked", (m) => ({ gen: int(m[1]) })],
  [/^generation (\d+) Next repeated gen-(\d+)'s Next(?: with Moved none)?, "(.*)"; torch stashed, chain stopped \((.+)\)$/s, "next-repeated",
    (m) => ({ gen: int(m[1]), of: int(m[2]), next: m[3], runDir: m[4] })],
  [/^generation (\d+) is a review generation: no Done-when clause moved for (\d+) generations$/s, "review-generation", (m) => ({ gen: int(m[1]), stalled: int(m[2]) })],
  [/^generation (\d+) is a triage generation(?: for gen-(\d+)'s block|: gen-(\d+) declared BLOCKED)$/s, "triage-generation", (m) => ({ gen: int(m[1]), from: int(m[2] ?? m[3]) })],
  [/^retrying generation (\d+) in (\d+(?:\.\d+)?)s$/s, "retrying", (m, attempts) => ({ gen: int(m[1]), attempt: attempts.get(int(m[1])) ?? null, seconds: Number(m[2]) })],
  [/^generation cap (\d+) reached; torch stashed, exiting$/s, "capped", (m) => ({ maxGens: int(m[1]) })],
  [/^STOP present; exiting$/s, "stopped", () => ({})],
  [/^refused: (.+)$/s, "refused", (m) => ({ reason: m[1] })],
  [/^generation pid (\d+) from a dead driver is still running; SIGTERM, it will be retried from the last torch$/s, "orphan-reaped", (m) => ({ pid: int(m[1]) })],
  [/^warning: git tree at (.+) is dirty at run start$/s, "dirty-tree", (m) => ({ cwd: m[1] })],
  [/^leftover (?:exclusive|emulator) processes \(left alone\): (.+)$/s, "leftover-processes", (m) => ({ pids: m[1].split(", ") })],
  [/^fatal: (.+)$/s, "fatal", (m) => ({ message: m[1] })],
];

function eventOf(ts, texts, attempts) {
  for (const text of texts) {
    for (const [pattern, kind, fieldsOf] of LINES) {
      const m = pattern.exec(text);
      if (!m) continue;
      const fields = fieldsOf(m, attempts);
      if (kind === "launch") attempts.set(fields.gen, fields.attempt);
      const event = driverEvent(kind, fields, ts);
      const leadLength = event.text.length - event.display.length;
      return {
        ...event,
        text,
        display: text.slice(leadLength),
        ...(event.textWithoutSpend !== undefined && { textWithoutSpend: text.replace(SPEND_CLAUSE, "") }),
      };
    }
  }
  return null;
}

function stampedBlocks(raw) {
  const blocks = [];
  for (const line of raw.split(/\r?\n/)) {
    const stamped = STAMPED_LINE.exec(line);
    if (stamped) blocks.push({ ts: stamped[1], line, continuation: [] });
    else blocks.at(-1)?.continuation.push(line);
  }
  for (const block of blocks) while (block.continuation.at(-1) === "") block.continuation.pop();
  return blocks;
}

export function eventsFromDriverLog(raw) {
  const events = [];
  const unconverted = [];
  // Legacy ended and retrying lines do not name their attempt; it is the one the generation's latest launch line announced.
  const attempts = new Map();
  for (const { ts, line, continuation } of stampedBlocks(raw)) {
    const singleSpaced = line[ts.length] === " ";
    const first = line.slice(ts.length + 1);
    const event = singleSpaced ? eventOf(ts, [[first, ...continuation].join("\n"), first], attempts) : null;
    if (event) events.push(event);
    else unconverted.push(line);
  }
  return { events, unconverted };
}

const isFile = (path) => { try { return statSync(path).isFile(); } catch { return false; } };
const hasEntry = (path) => { try { lstatSync(path); return true; } catch { return false; } };
const listing = (dir) => { try { return readdirSync(dir).sort(); } catch { return []; } };

function legacyRunDirs(root) {
  const dirs = [];
  for (const slug of listing(root)) {
    for (const run of listing(join(root, slug))) {
      const runDir = join(root, slug, run);
      if (isFile(driverLogPath(runDir)) && !hasEntry(driverEventsPath(runDir))) dirs.push(runDir);
    }
  }
  return dirs;
}

export function convertDriverLogs(root, { apply = false } = {}) {
  return legacyRunDirs(root).map((runDir) => {
    try {
      const { events, unconverted } = eventsFromDriverLog(readFileSync(driverLogPath(runDir), "utf8"));
      const converted = events.length > 0;
      if (converted && apply) writeFileSync(driverEventsPath(runDir), events.map((e) => `${JSON.stringify(e)}\n`).join(""), { flag: "wx" });
      return { runDir, events: events.length, unconverted, converted };
    } catch (e) {
      return { runDir, events: 0, unconverted: [], converted: false, error: e.message };
    }
  });
}

function main(args) {
  const unknown = args.filter((a) => a !== "--apply");
  if (unknown.length) {
    console.error(`convert-driver-log: unknown argument ${unknown[0]}; usage: convert-driver-log.mjs [--apply]`);
    process.exit(2);
  }
  const apply = args.includes("--apply");
  const results = convertDriverLogs(chainRoot(), { apply });
  for (const r of results) {
    if (r.error) {
      console.log(`failed ${r.runDir}: ${r.error}`);
      continue;
    }
    const verb = !r.converted ? "skip (no convertible lines)" : apply ? "wrote" : "would write";
    console.log(`${verb} ${driverEventsPath(r.runDir)}: ${r.events} events, ${r.unconverted.length} lines left in driver.log`);
    for (const line of r.unconverted) console.log(`    left: ${line}`);
  }
  const converted = results.filter((r) => r.converted).length;
  const failed = results.filter((r) => r.error).length;
  console.log(`${apply ? "converted" : "would convert"} ${converted} of ${results.length} runs with driver.log and no driver.jsonl${failed ? `, ${failed} failed` : ""}${apply ? "" : "; rerun with --apply to write"}`);
  if (failed) process.exitCode = 1;
}

if (invokedDirectly(import.meta.url)) main(process.argv.slice(2));
