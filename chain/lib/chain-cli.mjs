import { join, resolve } from "node:path";
import { driverLogPath } from "./run-layout.mjs";
import { ChainError, resolveRun, readRun, chainConfig } from "./chain-core.mjs";
import { assertNoLiveDriver, preflight, createWorktree, launchDriver, forwardSignalsToChild, runChain, stopRun, closeRun, answerBlocked, newRun, setRunLimits } from "./chain-supervisor.mjs";
import { CHAIN_FLAGS } from "./chain-flags.mjs";
import { migrateProjectKeys, adoptMovedProject } from "./migrate-keys.mjs";
import { noticeMovedProject } from "./moved-notice.mjs";
import { runSettings, runLimits, runSummary, liveSnapshot, generationSummaries, listRuns, withRunScope } from "./chain-runs.mjs";

const KNOWN_COMMAND_REFERENCE = new RegExp(`engram chain (?=(?:${Object.keys(CHAIN_FLAGS).join("|")})\\b)`, "g");

function positiveInt(name, v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ChainError(`--${name} must be a positive integer (got "${v}")`);
  return n;
}

function limitValue(name, v, whole) {
  const n = typeof v === "string" ? Number(v) : NaN;
  if (!(Number.isFinite(n) && n > 0) || (whole && !Number.isInteger(n))) {
    throw new ChainError(`--${name} must be a positive ${whole ? "whole number" : "number"} (got "${v}")`);
  }
  return n;
}

function limitFlags(flags) {
  return {
    maxGens: flags["max-gens"] === undefined ? null : limitValue("max-gens", flags["max-gens"], true),
    maxCost: flags["max-cost"] === undefined ? null : limitValue("max-cost", flags["max-cost"], false),
  };
}

const describeBase = (w) => (w.baseRef ? `${w.baseRef} ${w.base.slice(0, 7)}` : w.base);

async function cmdStart(flags, pos, cwd, prog) {
  const runDir = resolveRun(pos[0], cwd);
  assertNoLiveDriver(runDir, prog);
  const limits = limitFlags(flags);
  if (limits.maxGens !== null || limits.maxCost !== null) setRunLimits(runDir, limits);
  if (flags.worktree !== undefined) {
    if (flags.worktree === "" || pos.length > 1) throw new ChainError("--worktree takes its base ref only as --worktree=<ref>; a space-separated ref is not read");
    const run = readRun(runDir);
    const problems = preflight(runDir, run, runSettings(run));
    if (problems.length) throw new ChainError(`refused: ${problems.join("; ")}`);
    const made = createWorktree(runDir, typeof flags.worktree === "string" ? flags.worktree : undefined);
    if (made.liveDirty) console.log(`warning: the live checkout at ${run.cwd} has uncommitted changes; they are not in the worktree`);
    if (made.gitignoreAdded) console.log(`added .worktrees/ to ${join(made.root, ".gitignore")}`);
    console.log(`worktree ${made.path} on ${made.branch} (base ${describeBase(made)})`);
  }
  const cut = flags.cut === undefined ? undefined : positiveInt("cut", flags.cut);
  if (flags.detach === true) {
    const run = readRun(runDir);
    const settings = { ...chainConfig(run.cwd), ...run.budgets };
    const problems = preflight(runDir, run, settings);
    if (problems.length) throw new ChainError(`refused: ${problems.join("; ")}`);
    const { pid, caffeinate } = launchDriver(runDir, run, cut, prog);
    console.log(`detached driver pid ${pid}${caffeinate ? " (caffeinate -d)" : ""}; log ${driverLogPath(runDir)}`);
    return 0;
  }
  forwardSignalsToChild(runDir);
  const result = await runChain(runDir, { cut, prog });
  return result.outcome === "done" || result.outcome === "closed" || result.outcome === "blocked" || result.outcome === "stopped" || result.outcome === "next-repeated" ? 0 : 1;
}

function cmdStatusJson(pos, cwd) {
  if (!pos[0]) {
    noticeMovedProject(cwd);
    console.log(JSON.stringify({ runs: listRuns({ cwd, skipUnreadable: true }) }));
    return 0;
  }
  const runDir = resolveRun(pos[0], cwd);
  const run = readRun(runDir);
  const { maxGens, maxCost } = runLimits(runDir, run);
  const limits = { gen_wall_clock_hours: runSettings(run).gen_wall_clock_hours, max_gens: maxGens, ...(maxCost !== null && { max_cost_usd: maxCost }) };
  console.log(JSON.stringify(withRunScope([runDir], () => ({ summary: runSummary(runDir), limits, live: liveSnapshot(runDir), generations: generationSummaries(runDir) }))));
  return 0;
}

function cmdStatus(flags, pos, cwd) {
  if (typeof flags.json === "string") throw new ChainError("--json takes no value");
  if (flags.json === true) return cmdStatusJson(pos, cwd);
  const runDir = resolveRun(pos[0], cwd);
  const summary = runSummary(runDir);
  const live = liveSnapshot(runDir);
  const torches = generationSummaries(runDir).filter((g) => g.torch).length;
  const run = readRun(runDir);
  const settings = runSettings(run);
  const { maxGens, maxCost } = runLimits(runDir, run);
  const marks = Object.entries(summary.marks).filter(([, present]) => present).map(([name]) => name.toUpperCase());
  const driver = summary.driverPid ? ` · driver pid ${summary.driverPid} ${summary.driverAlive ? "alive" : "dead"}` : "";
  console.log([
    `run         ${runDir}`,
    `goal        ${summary.goal}`,
    `check       ${summary.check || "-"}`,
    `cwd         ${summary.cwd}`,
    ...(summary.worktree ? [`worktree    ${summary.worktree.path} · ${summary.worktree.branch} · base ${describeBase(summary.worktree)}`] : []),
    `started     ${summary.started}`,
    `limits      wall-clock ${settings.gen_wall_clock_hours}h · generations capped at ${maxGens}${maxCost === null ? "" : ` · cost budget $${maxCost} ($${summary.cost.toFixed(2)} spent)`}`,
    `generations ${summary.generations}${live ? ` (latest gen-${live.n}.jsonl)` : ""} · torches ${torches}`,
    `cost        $${summary.cost.toFixed(2)}`,
    ...(summary.closed ? [`closed      by ${summary.closed.by}${summary.closed.ts ? ` at ${summary.closed.ts}` : ""}: ${summary.closed.reason || "(no reason)"}`] : []),
    `live        ${summary.childAlive ? `yes, pid ${summary.childPid}` : "no"}${driver}${marks.length ? ` · ${marks.join(" ")} present` : ""}`,
  ].join("\n"));
  if (live) {
    console.log(`\nlast assistant lines of gen-${live.n}.jsonl:`);
    for (const l of live.lastSaid) console.log(`  ${l}`);
  }
  return 0;
}

function cmdStop(pos, cwd) {
  const { pid, signalled } = stopRun(resolveRun(pos[0], cwd));
  console.log(signalled ? `STOP written; SIGTERM sent to generation pid ${pid}` : "STOP written; no live generation");
  return 0;
}

function cmdClose(flags, pos, cwd) {
  const runDir = resolveRun(pos[0], cwd);
  closeRun(runDir, typeof flags.reason === "string" ? flags.reason : "");
  console.log(`CLOSED written in ${runDir}`);
  return 0;
}

async function cmdAnswer(pos, cwd, prog) {
  const runDir = resolveRun(undefined, cwd);
  assertNoLiveDriver(runDir, prog);
  const torch = answerBlocked(runDir, pos.join(" ").trim());
  console.log(`answered gen-${torch}.torch.md; restarting ${runDir}`);
  return cmdStart({}, [runDir], cwd, prog);
}

function cmdMigrate(flags, pos, cwd) {
  if (pos.length) throw new ChainError(`migrate takes no path argument (got "${pos[0]}"); to adopt a moved project's items run: engram chain migrate --from <old path>`);
  if (flags.from === true || flags.from === "") throw new ChainError("--from takes the old project path");
  for (const line of flags.from === undefined ? migrateProjectKeys() : adoptMovedProject(resolve(cwd, flags.from), cwd)) console.log(line);
  return 0;
}

export async function chainCommand(sub, flags, pos, cwd = process.cwd(), prog = "engram chain") {
  try {
    if (!Object.hasOwn(CHAIN_FLAGS, sub)) throw new ChainError(`${prog} new|start|status|stop|answer|close|migrate — see ${prog} --help`);
    const bad = Object.keys(flags).filter((k) => k !== "help" && !CHAIN_FLAGS[sub].includes(k));
    if (bad.length) throw new ChainError(`${prog} ${sub}: unknown flag${bad.length > 1 ? "s" : ""} ${bad.map((b) => `--${b}`).join(", ")}`);
    if (sub === "new") {
      const str = (v) => (typeof v === "string" ? v : undefined);
      console.log(newRun({ goal: str(flags.goal), name: str(flags.name), check: str(flags.check), torch: str(flags.torch), noMcp: flags["no-mcp"] === true, ...limitFlags(flags), cwd }));
      return 0;
    }
    if (sub === "start") return await cmdStart(flags, pos, cwd, prog);
    if (sub === "status") return cmdStatus(flags, pos, cwd);
    if (sub === "stop") return cmdStop(pos, cwd);
    if (sub === "close") return cmdClose(flags, pos, cwd);
    if (sub === "migrate") return cmdMigrate(flags, pos, cwd);
    return await cmdAnswer(pos, cwd, prog);
  } catch (e) {
    if (!(e instanceof ChainError)) throw e;
    const message = e.message.replace(/^engram chain\b/, prog).replace(KNOWN_COMMAND_REFERENCE, `${prog} `);
    console.error(message.startsWith(prog) ? message : `${prog}: ${message}`);
    return 1;
  }
}
