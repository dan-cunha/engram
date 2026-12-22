// chain driver. A loop with no context of its own: each generation is one
// `claude -p "/goal ..."` run, the run dir is the only state, and the next
// generation starts from the torch the last one wrote.
import { readFileSync, writeFileSync, appendFileSync, existsSync, rmSync, linkSync, renameSync, openSync, closeSync, statSync, fstatSync, readSync, realpathSync, accessSync, constants } from "node:fs";
import { join, basename, dirname, resolve, relative, delimiter } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { torchFit, DEFAULT_MAX_TORCH_LINES, listSavedTorches, saveTorch, dropSavedTorchesOfRun } from "./torch-files.mjs";
import { slugify, deriveTitle } from "./text.mjs";
import { execCwd } from "./run-cwd.mjs";
import { driverEvent, appendDriverEvent } from "./driver-events.mjs";
import {
  DRIVER_EVENTS_FILE, runKeyOf, createRunDir, writeRunJson, runJsonPath, createToolsDir, writeContract, readContract, driverLogPath, writeChildPid,
  clearChildPid, writeDriverPid, clearDriverPid, driverPidPath, isStopped, isDone, isClosed, isCleared, isAutotorch, writeClosed, writeStop, writeCleared, writeAnswer, clearDone, torchPath, logPath, errPath,
  reviewPath, triagePath, writeTorch, markReview, markTriage, markNextRepeated, logIndexes,
} from "./run-layout.mjs";
import { ChainError, generationName, readChildPid, readDriverPid, readRun, cutThreshold, processAlive, chainConfig } from "./chain-core.mjs";
import { newestTorch, isOpenBlock, blockedQuestion, insertAnswer, readTorch, blockedState, closedReason, blockTriage, stallCounts, repeatedNext, isStalledTorch } from "./chain-torch.mjs";
import { notify } from "./chain-notify.mjs";
import { autofireSection } from "./autotorch.mjs";
import { costSoFar, attemptsOf } from "./chain-log.mjs";
import { runState, runLimits, DEFAULT_MAX_GENS, positiveInteger, positiveNumber } from "./chain-runs.mjs";
import { HEADLESS_DENY_LIST, HEADLESS_NEVER_ASK, PARKED_HEADING, headlessWaitingActsLine, HEADLESS_NO_STASH_LINE } from "./wait-list.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK_PATH = resolve(HERE, "..", "hooks", "chain-stop.mjs");
const CUT_HOOK_PATH = resolve(HERE, "..", "hooks", "chain-cut.mjs");
const CLI_PATH = join(HERE, "cli.mjs");

export const STALL_STOP_GENS = 3;
const CHECK_OUTPUT_STASH_CHARS = 2000;
const GOAL_ARG_LIMIT = 4000;
const TELL_NEXT_CHARS = 80;
const RETRY_WAITS_MS = [30_000, 120_000, 480_000];
const STOP_POLL_MS = 1000;
const DONE_IDLE_MS = 120_000;
const RESULT_TAIL_BYTES = 256 * 1024;
const SCRUBBED_ENV = ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID"];
// settings.json hooks are bare command names resolved from here.
const TOOL_BIN = join(homedir(), ".claude", "bin");

export function contractText(runDir, extra = []) {
  return [
    `- ${HEADLESS_NEVER_ASK} \`## Next\` starts with \`BLOCKED:\` only when the question blocks a Done-when clause and no other Done-when clause can move without the answer; quote that clause in Next. Any other question for the user is parked: list it under \`${PARKED_HEADING}\` in the torch and in the thread's notes, skip that item, keep working.`,
    "- A message that arrives from the user's own session or from a dashboard mid-generation is the one exception: treat it as the user's instruction for this generation.",
    "- File every result in the thread's `notes/*.md` before writing the torch. A torch is pointers; the notes are the memory.",
    "- Measure the torch with `torch fit` before writing it to the torch path (body on stdin, or `torch fit < <file>` on a draft under `notes/`); recompress if over.",
    `- Tools a finding or a later generation relies on go in the project repo and are committed; only throwaway scratch goes under \`${runDir}/tools/\`, never the scratchpad.`,
    "- Before writing the torch, commit your own changes. When a file also holds changes you didn't make, stage only your hunks (`git apply --cached`); someone else's uncommitted edits never excuse leaving yours uncommitted. A diff saved under `tools/` is not a commit. An unapproved change carries `PROPOSED — unapproved` in its commit message.",
    `- ${headlessWaitingActsLine(PARKED_HEADING)}`,
    "- Rules from the project's `CLAUDE.md` apply.",
    "- The chain hooks report context and, past the cut, refuse every tool call except the hand-off; never estimate context from the status line.",
    "- Finish fast: beyond what this contract requires, do the least work that genuinely meets the Done-when condition. A hand-off at a work boundary is not extra work.",
    "- Hand off at a work boundary, not only at the cut: once a chunk of work has moved a Done-when clause and is committed and in notes, write the torch now if the next chunk needs different files, logs or reasoning than this context holds. Keep going when the next step reuses what is already loaded, such as carrying out a plan, spec or code this context already read. Below the cut, the chain hook refuses a torch whose `## Moved` is `none` unless its Next is `BLOCKED:`.",
    `- When the Done-when condition holds, first gather every still-open item under \`${PARKED_HEADING}\` from this thread's torches and notes into one list in \`${runDir}/notes/pending.md\` (one line each, dropping any since answered); then Write an empty file named DONE in \`${runDir}/\`, end your final message with that list, and stop. Do the same gather before a torch whose Next is \`BLOCKED:\` in a triage generation, since the chain stops there; a \`BLOCKED:\` torch from any other generation goes to triage first, so skip the gather.`,
    HEADLESS_NO_STASH_LINE,
    "- Every inference the work rests on goes in the torch's `## Beliefs`, never in `## Where`, one line each: `- [id·N] claim — evidence: <pointer> — check: `<one command>` → <result that keeps it true>`. N counts generations since the check last passed: carry each belief forward at N+1, reset it to 0 when its check passes, drop it when the check fails or it no longer bears on Next.",
    "- Before acting on Next, run the check of the one belief Next rests on, unless its N is 0 or 1. A failed check voids that belief and the Next built on it: re-plan from the evidence. Check nothing else at generation start.",
    "- A null result (0 hits, no change) from a diag or measurement tool counts as evidence only after that tool has fired on a known case; until then record it as untested, not as a finding.",
    "- Every torch has `## Moved`: the Done-when clause this generation advanced, with a pointer to the evidence, or `none`.",
    ...extra.filter((line) => typeof line === "string" && line.trim()),
    "",
  ].join("\n");
}

function torchFromSource(source, cwd) {
  if (existsSync(source) && statSync(source).isFile()) return readFileSync(source, "utf8").trim();
  const stashes = listSavedTorches(cwd);
  const stash = stashes.find((s) => s.name === source) || stashes.find((s) => s.name.includes(source));
  if (!stash) throw new ChainError(`--torch "${source}" is neither a file nor a stashed torch slug`);
  return stash.body.trim();
}

export function setRunLimits(runDir, { maxGens = null, maxCost = null }) {
  if (maxGens !== null && positiveInteger(maxGens) === null) throw new ChainError("--max-gens takes a positive whole number");
  if (maxCost !== null && positiveNumber(maxCost) === null) throw new ChainError("--max-cost takes a positive number of dollars");
  const run = readRun(runDir);
  writeRunJson(runDir, { ...run, budgets: { ...run.budgets, ...(maxGens !== null && { max_gens: maxGens }), ...(maxCost !== null && { max_cost_usd: maxCost }) } });
}

export function newRun({ goal, check, name, torch, torchBody, noMcp = false, maxGens = null, maxCost = null, cwd = process.cwd(), originSession = process.env.CLAUDE_CODE_SESSION_ID || null }) {
  if (!goal || typeof goal !== "string") throw new ChainError('engram chain new: --goal "Done when: <condition>" is required');
  if (maxGens !== null && !(Number.isInteger(maxGens) && maxGens > 0)) throw new ChainError("engram chain new: --max-gens takes a positive whole number");
  if (maxCost !== null && !(typeof maxCost === "number" && Number.isFinite(maxCost) && maxCost > 0)) throw new ChainError("engram chain new: --max-cost takes a positive number of dollars");
  const defaults = chainConfig(cwd);
  const body = torchBody ?? (torch ? torchFromSource(torch, cwd) : null);
  const runDir = createRunDir(cwd);
  createToolsDir(runDir);
  writeRunJson(runDir, {
    goal,
    name: name || null,
    check: check || null,
    no_mcp: noMcp,
    cwd,
    started: new Date().toISOString(),
    budgets: {
      gen_wall_clock_hours: defaults.gen_wall_clock_hours,
      max_gens: maxGens ?? DEFAULT_MAX_GENS,
      ...(maxCost ? { max_cost_usd: maxCost } : {}),
    },
    origin_session: originSession,
  });
  writeContract(runDir, contractText(runDir, defaults.contract_extra));
  if (body) writeTorch(runDir, 0, body);
  return runDir;
}

export function answerBlocked(runDir, text) {
  if (!text) throw new ChainError('engram chain answer: pass the answer text, engram chain answer "<text>"');
  if (isClosed(runDir)) throw new ChainError(`the run in ${runDir} is closed; remove CLOSED to reopen it`);
  const newest = newestTorch(runDir);
  if (!newest || !isOpenBlock(newest.body)) throw new ChainError(`the newest torch in ${runDir} is not an unanswered BLOCKED: Next line`);
  const blocked = newest.n;
  const question = blockedQuestion(newest.body);
  writeTorch(runDir, blocked, insertAnswer(newest.body, text));
  writeAnswer(runDir, text);
  dropAnsweredPending(runDir, question);
  return blocked;
}

const pendingKey = (line) => line.trim().replace(/^[-*]\s+/, "").toLowerCase().replace(/\s+/g, " ").replace(/[.\s]+$/, "");

function dropAnsweredPending(runDir, question) {
  let lines;
  try { lines = readFileSync(pendingPath(runDir), "utf8").split("\n"); } catch { return; }
  const isItem = (l) => l.trim() && !l.trim().startsWith("#");
  const kept = lines.filter((l) => !(isItem(l) && pendingKey(l) === pendingKey(question)));
  if (kept.length === lines.length) return;
  if (kept.some(isItem)) writeFileSync(pendingPath(runDir), kept.join("\n"));
  else rmSync(pendingPath(runDir), { force: true });
}

// ---- prompt ----------------------------------------------------------------

export function goalCondition({ goal, runDir, n }) {
  return [
    `${goal.trim().replace(/[.\s]+$/, "")}.`,
    `Or this generation is done when: a torch has been written to ${torchPath(runDir, n)}`,
    "(at a work boundary, or when the chain hook asks for it past the cut), or its Next line starts with",
    "BLOCKED: quoting a Done-when clause that waits on a decision only the user can make, when no other clause can move without it.",
    "A Next line starting CLOSED: <reason> instead ends the chain: the Done-when condition can never hold.",
  ].join("\n");
}

function checkFailureBlock(checkFailure, room) {
  if (!checkFailure) return "";
  const header = `The completion check exited ${checkFailure.code}; output tail:\n`;
  const tailRoom = room - header.length - 2;
  if (tailRoom < 40) return "";
  const out = checkFailure.output.trim();
  return `${header}${out.length > tailRoom ? out.slice(-tailRoom) : out}\n\n`;
}

function reviewBlock(stalledGens) {
  if (!stalledGens) return "";
  return `Review generation: no Done-when clause has moved for ${stalledGens} generations. Before any other work, run the check of every belief in the torch, re-read the issue notes and the raw evidence the torch points at, and attack the premise chain behind Next (adversarial-review skill). Then keep Next (keeping it with nothing moved ends the chain), rewrite it, or, only if the answer blocks a Done-when clause and no other clause can move, end with a BLOCKED: Next quoting that clause and naming the question.\n\n`;
}

function triageBlock(triage) {
  if (!triage) return "";
  return `Triage generation: the torch's Next is an unanswered BLOCKED question. First check whether any Done-when work can go ahead without the answer. If it can, park the question under \`${PARKED_HEADING}\` in the torch and in the thread's notes, and do that work. If nothing can, end with a BLOCKED: Next quoting the Done-when clause it blocks.\n\n`;
}

export function buildPrompt({ goal, runDir, n, torch, torchPath, checkFailure = null, reviewStalledGens = 0, triage = false }) {
  const condition = goalCondition({ goal, runDir, n });
  const review = reviewBlock(reviewStalledGens) + triageBlock(triage);
  const inlineFixed = condition.length + 2 + review.length + torch.trim().length;
  const inlineFailure = checkFailureBlock(checkFailure, GOAL_ARG_LIMIT - 1 - inlineFixed);
  const inline = `${condition}\n\n${review}${inlineFailure}${torch.trim()}`;
  if (inline.length < GOAL_ARG_LIMIT) return `/goal ${inline}`;
  const pointer = `Your torch is the file ${torchPath}. Read it before anything else: it carries your Next, Where, State and Traps.`;
  const failure = checkFailureBlock(checkFailure, GOAL_ARG_LIMIT - 1 - condition.length - 2 - review.length - pointer.length);
  const arg = `${condition}\n\n${review}${failure}${pointer}`;
  if (arg.length >= GOAL_ARG_LIMIT) {
    throw new ChainError(`/goal argument is ${arg.length} chars, limit is under ${GOAL_ARG_LIMIT}: shorten the goal`);
  }
  return `/goal ${arg}`;
}

// ---- inspection ------------------------------------------------------------

const validCap = (cap) => Number.isInteger(cap) && cap > 0;

export function inspectGeneration(runDir, n, torchCap, torchLineCap = DEFAULT_MAX_TORCH_LINES) {
  const body = readTorch(runDir, n);
  if (body !== null && closedReason(body) !== null) return { kind: "closed", body };
  if (isStopped(runDir)) return { kind: "stopped" };
  if (body !== null && blockedState(body)) return { kind: "blocked", body };
  if (isDone(runDir)) return { kind: "done" };
  if (body === null) return { kind: "none", why: "ended without a hand-off" };
  if (torchCap !== null && !validCap(torchCap)) return { kind: "fatal", message: `cannot measure the torch: chain.torch_max_chars must be null or a positive whole number (got ${JSON.stringify(torchCap)})` };
  if (torchLineCap !== null && !validCap(torchLineCap)) return { kind: "fatal", message: `cannot measure the torch: chain.torch_max_lines must be null or a positive whole number (got ${JSON.stringify(torchLineCap)})` };
  if (torchCap === null && torchLineCap === null) return { kind: "torch", body };
  const fit = torchFit(body, torchCap ?? Infinity, torchLineCap);
  if (fit.over) return { kind: "torch", body, overcap: true, fit };
  return { kind: "torch", body };
}

// ---- host checks -----------------------------------------------------------

export function exclusivePids(names = []) {
  const found = [];
  for (const name of names) {
    try {
      const out = execFileSync("pgrep", ["-x", name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      for (const pid of out.split("\n").filter(Boolean)) found.push(`${name}:${pid}`);
    } catch {}
  }
  return found;
}

export function freeDiskGb(cwd) {
  const out = execFileSync("df", ["-k", cwd], { encoding: "utf8" }).trim().split("\n").at(-1);
  return Number(out.split(/\s+/)[3]) / (1024 * 1024);
}

function gitDirty(cwd) {
  try {
    return execFileSync("git", ["-C", cwd, "status", "--porcelain"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() !== "";
  } catch { return false; }
}

export function preflight(runDir, run, settings) {
  const problems = [];
  if (run.worktree && !existsSync(execCwd(run))) {
    return [`worktree ${execCwd(run)} is missing; restore it with \`git -C ${run.cwd} worktree add ${run.worktree.path} ${run.worktree.branch}\`, or delete the "worktree" key from ${runJsonPath(runDir)} to run in the live checkout`];
  }
  const allowed = run.allow_emulators ?? [];
  const exclusive = exclusivePids(settings.exclusive_processes).filter((entry) => !allowed.includes(entry.split(":")[0]));
  if (exclusive.length) problems.push(`exclusive process already running (${exclusive.join(", ")}); the chain will not start next to it`);
  const free = freeDiskGb(execCwd(run));
  if (free < settings.free_disk_floor_gb) problems.push(`free disk ${free.toFixed(1)} GB is under the ${settings.free_disk_floor_gb} GB floor`);
  if (isStopped(runDir)) problems.push(`STOP exists in ${runDir}; remove it to resume`);
  if (isClosed(runDir)) problems.push(`CLOSED exists in ${runDir}; remove it to resume`);
  const auth = spawnSync("claude", ["auth", "status"], { cwd: execCwd(run), env: childEnv(), stdio: "ignore", timeout: 30_000 });
  if (!auth.error && auth.status !== 0) problems.push("claude is not logged in here (over SSH on macOS the login keychain is locked: run `security unlock-keychain` in that session first)");
  return problems;
}

// ---- generation process ----------------------------------------------------

let liveChild = null;

export function childEnv(runDir) {
  // A generation that ends its turn to await a background subagent must be woken by the notification, not have the subagent killed after 10 min.
  const env = { MCP_TOOL_TIMEOUT: "300000", ...process.env, CLAUDE_CODE_RETRY_WATCHDOG: "1", CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" };
  for (const name of SCRUBBED_ENV) delete env[name];
  if (runDir) env.ENGRAM_CHAIN_RUN = runDir; else delete env.ENGRAM_CHAIN_RUN;
  const dirs = (env.PATH ?? "").split(delimiter).filter(Boolean);
  if (!dirs.includes(TOOL_BIN)) env.PATH = [...dirs, TOOL_BIN].join(delimiter);
  return env;
}

export function claudeArgs({ prompt, contract, runDir, n, cut, name, model, effort = null, noMcp = false }) {
  const settings = {
    hooks: {
      Stop: [{ hooks: [{ type: "command", command: `"${process.execPath}" "${HOOK_PATH}" "${runDir}" ${n} ${cut}` }] }],
      PreToolUse: [{ hooks: [{ type: "command", command: `"${process.execPath}" "${CUT_HOOK_PATH}" "${runDir}" ${n} ${cut}` }] }],
    },
    worktree: { bgIsolation: "none" },
    crossSessionInbound: "accept",
    // The unauthenticated claude.ai connector shadows the signed-in platform plugin server in headless runs.
    deniedMcpServers: [{ serverName: "claude.ai platform" }],
  };
  return [
    "-p", prompt,
    "--model", model,
    ...(effort ? ["--effort", effort] : []),
    "--permission-mode", "bypassPermissions",
    "--permission-prompts", "none",
    "--disallowedTools", ...HEADLESS_DENY_LIST,
    "--settings", JSON.stringify(settings),
    "--append-system-prompt", contract,
    "--output-format", "stream-json",
    "--verbose",
    "--name", name,
    ...(noMcp ? ["--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}'] : []),
  ];
}

function doneIdleMs() {
  const env = process.env.ENGRAM_CHAIN_DONE_IDLE_MS;
  return env && /^\d+$/.test(env) ? Number(env) : DONE_IDLE_MS;
}

function endsWithResultIgnoringSystem(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const len = Math.min(size, RESULT_TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString("utf8").trimEnd().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const type = JSON.parse(lines[i])?.type;
      if (type !== "system") return type === "result";
    }
    return false;
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}

// A generation that wrote DONE or its torch, ended its turn with a result event (trailing system events aside), and then logged nothing for doneIdleMs is finished but did not exit.
function finishedButAlive(runDir, n, idleMs) {
  if (!isDone(runDir) && !existsSync(torchPath(runDir, n))) return false;
  let mtime;
  try { mtime = statSync(logPath(runDir, n)).mtimeMs; } catch { return false; }
  return Date.now() - mtime >= idleMs && endsWithResultIgnoringSystem(logPath(runDir, n));
}

function launchGeneration({ runDir, run, n, prompt, cut, settings }) {
  return new Promise((done) => {
    const out = openSync(logPath(runDir, n), "a");
    const err = openSync(errPath(runDir, n), "a");
    const args = claudeArgs({
      prompt, contract: readContract(runDir),
      runDir, n, cut, name: generationName(runDir, n), model: settings.model, effort: settings.effort, noMcp: run.no_mcp === true,
    });
    const child = spawn("claude", args, { cwd: execCwd(run), env: childEnv(runDir), stdio: ["ignore", out, err] });
    closeSync(out); closeSync(err);
    liveChild = child;
    let timedOut = false, stopped = false, settled = false, idleKilled = false;
    const idleMs = doneIdleMs();
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(wallClock);
      clearInterval(stopWatch);
      liveChild = null;
      clearChildPid(runDir);
      done({ timedOut, stopped, idleKilled, ...result });
    };
    const wallClock = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, settings.gen_wall_clock_hours * 3600_000);
    const stopWatch = setInterval(() => {
      if (!stopped && isStopped(runDir)) { stopped = true; child.kill("SIGTERM"); }
      if (!idleKilled && finishedButAlive(runDir, n, idleMs)) { idleKilled = true; child.kill("SIGTERM"); }
    }, STOP_POLL_MS);
    child.once("error", (error) => finish({ error: error.message }));
    child.once("exit", (code, signal) => finish({ code, signal }));
    if (child.pid) writeChildPid(runDir, child.pid);
  });
}

function isClaudeProcess(pid) {
  try {
    return /claude/.test(execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch { return false; }
}

async function reapOrphan(runDir, emit, sleep) {
  const pid = readChildPid(runDir);
  if (!pid) return;
  if (isClaudeProcess(pid)) {
    emit("orphan-reaped", { pid });
    process.kill(pid, "SIGTERM");
    for (let i = 0; i < 30 && isClaudeProcess(pid); i++) await sleep(1000);
  }
  clearChildPid(runDir);
}

async function waitUnlessStopped(runDir, ms, sleep) {
  for (let left = ms; left > 0 && !isStopped(runDir); left -= STOP_POLL_MS) await sleep(Math.min(STOP_POLL_MS, left));
}

function runCheck(run) {
  const r = spawnSync("sh", ["-c", run.check], { cwd: execCwd(run), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 1, output: `${r.stdout || ""}${r.stderr || ""}` };
}

export function doneRecord(torch, n, checked = true) {
  if (!torch) return torch;
  const verdict = checked ? "Done-when check passed" : "Done-when unchecked, declared done by the generation (no --check)";
  return torch.replace(/^##\s+Next\b.*$/m, `## Next   none — chain done at generation ${n}, ${verdict}; record only, nothing to resume`);
}

function generationsWithoutCost(runDir) {
  return logIndexes(runDir).filter((n) => attemptsOf(runDir, n).some((a) => a.cost == null));
}

const checkFailurePath = (runDir) => join(runDir, "check-failure.json");
const saveCheckFailure = (runDir, failure) => writeFileSync(checkFailurePath(runDir), JSON.stringify(failure));
const clearCheckFailure = (runDir) => rmSync(checkFailurePath(runDir), { force: true });
function loadCheckFailure(runDir) {
  try { return JSON.parse(readFileSync(checkFailurePath(runDir), "utf8")); } catch { return null; }
}

export const pendingPath = (runDir) => join(runDir, "notes", "pending.md");

export function pendingItems(runDir) {
  try { return readFileSync(pendingPath(runDir), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")); }
  catch { return []; }
}

const pendingNote = (items) => (items.length ? ` — ${items.length} pending` : "");

function stashFor(runDir, run, prefix, torch, kind, withPending = false) {
  if (!torch) return;
  const title = `${prefix}: ${deriveTitle(run.goal)}`;
  const items = withPending ? pendingItems(runDir) : [];
  const body = items.length ? `${torch}\n\n## Pending (needs ${autofireSection(run.cwd).user_name})\n${items.join("\n")}` : torch;
  saveTorch(run.cwd, { name: slugify(title), title, body, run: runKeyOf(runDir), kind });
}

// A driver is `cli.mjs start <this run>` (detached, possibly under caffeinate) or a foreground `cli.mjs start`/`answer`, whose run dir is implicit.
// ps cannot tell a dead pid from a missing ps binary, so an unreadable command counts as a driver only while the pid is still alive.
function isChainDriverProcess(pid, runDir) {
  let command;
  try {
    command = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch { return processAlive(pid); }
  const at = command.indexOf(CLI_PATH);
  if (at < 0) return false;
  const args = command.slice(at + CLI_PATH.length).trim();
  if (/^answer\b/.test(args)) return true;
  return /^start\b/.test(args) && (args.includes(runDir) || !/\s\//.test(args));
}

// A detached driver is recorded under its launcher's pid (caffeinate or itself) until it claims the run under its own.
const ownDriverPids = () => [process.pid, process.ppid];

export function liveDriverPid(runDir) {
  const pid = readDriverPid(runDir);
  if (!pid || ownDriverPids().includes(pid) || !processAlive(pid) || !isChainDriverProcess(pid, runDir)) return null;
  return pid;
}

const liveDriverRefusal = (runDir, pid, prog) =>
  new ChainError(`${runDir} already has a live driver, pid ${pid}; nothing was changed. Stop it first: ${prog} stop ${runDir} (the driver exits after STOP), or kill ${pid}`);

export function assertNoLiveDriver(runDir, prog = "engram chain") {
  const pid = liveDriverPid(runDir);
  if (pid) throw liveDriverRefusal(runDir, pid, prog);
}

export function claimDriver(runDir, prog = "engram chain") {
  const lockPath = driverPidPath(runDir);
  const claimFile = `${lockPath}.${process.pid}`;
  writeFileSync(claimFile, `${process.pid}\n`);
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { linkSync(claimFile, lockPath); return; } catch (e) {
        if (e.code !== "EEXIST") throw new ChainError(`cannot take the driver lock on ${runDir}: ${e.message}`);
      }
      const holder = readDriverPid(runDir);
      if (ownDriverPids().includes(holder)) { writeDriverPid(runDir, process.pid); return; }
      const live = liveDriverPid(runDir);
      if (live) throw liveDriverRefusal(runDir, live, prog);
      discardStaleLock(runDir, holder);
    }
    throw new ChainError(`could not take the driver lock on ${runDir}; another start is racing for it`);
  } finally {
    rmSync(claimFile, { force: true });
  }
}

// Renaming the lock away is atomic where read-then-delete is not: a racer that linked a fresh lock between our read and our delete is caught by the pid check on what we renamed, and its lock is put back.
export function discardStaleLock(runDir, staleHolder) {
  const lockPath = driverPidPath(runDir);
  const taken = `${lockPath}.stale.${process.pid}`;
  try { renameSync(lockPath, taken); } catch { return; }
  try {
    const grabbed = Number(readFileSync(taken, "utf8").trim()) || null;
    if (grabbed !== staleHolder) {
      try { linkSync(taken, lockPath); } catch {}
    }
  } finally {
    rmSync(taken, { force: true });
  }
}

function releaseDriver(runDir) {
  if (readDriverPid(runDir) === process.pid) clearDriverPid(runDir);
}

export async function runChain(runDir, opts = {}) {
  const prog = opts.prog || "chain";
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log = opts.log || ((m, ts) => console.log(`${ts} ${m}`));
  let appendFailureReported = false;
  const emit = (kind, fields = {}) => {
    const event = driverEvent(kind, fields, undefined, prog);
    try {
      appendDriverEvent(runDir, event);
    } catch (e) {
      if (!appendFailureReported) console.error(`${prog}: cannot append to ${DRIVER_EVENTS_FILE}: ${e.message}`);
      appendFailureReported = true;
    }
    log(event.text, event.ts);
  };
  const tell = opts.notify || ((message) => notify(message, prog));
  const run = readRun(runDir);
  const settings = { ...chainConfig(run.cwd), ...run.budgets };
  const cut = cutThreshold(run.cwd, opts.cut);

  const refuse = (reason) => {
    emit("refused", { reason });
    tell(`${prog} refused: ${reason}`);
    return { outcome: "refused", reason };
  };

  try {
    claimDriver(runDir, prog);
  } catch (e) {
    if (!(e instanceof ChainError)) throw e;
    log(`${prog} refused: ${e.message}`, new Date().toISOString());
    return { outcome: "refused", reason: e.message };
  }
  try {
    const problems = preflight(runDir, run, settings);
    if (problems.length) return refuse(problems.join("; "));
    await reapOrphan(runDir, emit, sleep);
    if (gitDirty(execCwd(run))) emit("dirty-tree", { cwd: execCwd(run) });

    const newest = newestTorch(runDir);
    if (!newest) return refuse(`no gen-N.torch.md in ${runDir}; the run has nothing to start from`);
    if (blockTriage(runDir) === "triaged") return refuse(`gen-${newest.n}.torch.md is BLOCKED and unanswered; run ${prog} answer "<text>"`);

    let n = newest.n + 1;
    const limits = runLimits(runDir, run);
    const { maxGens, maxCost } = limits;
    if (limits.recordedMaxGens === null) setRunLimits(runDir, { maxGens });
    let checkFailure = loadCheckFailure(runDir);
    let checkFailures = 0;
    let stalledGens = 0;

    async function runOneGeneration() {
      for (let attempt = 0; ; attempt++) {
        if (isStopped(runDir)) return { kind: "stopped" };
        const bound = boundReached();
        if (bound) return { kind: "bound", bound };
        if (attempt > 0) {
          const leftovers = exclusivePids(settings.exclusive_processes);
          if (leftovers.length) emit("leftover-processes", { pids: leftovers });
        }
        const input = newestTorch(runDir, n);
        const stall = stallCounts(runDir, n);
        const triaging = blockTriage(runDir, n) === "untriaged" || existsSync(triagePath(runDir, n));
        const reviewing = existsSync(reviewPath(runDir, n)) || stall.sinceReview >= settings.stall_review_gens;
        let prompt;
        try {
          prompt = buildPrompt({
            goal: run.goal, runDir, n, torch: input.body, torchPath: torchPath(runDir, input.n), checkFailure,
            reviewStalledGens: reviewing ? Math.max(stall.stalled, 1) : 0,
            triage: triaging,
          });
        }
        catch (e) {
          emit("fatal", { message: e.message });
          tell(`${prog} stopped: ${e.message}`);
          return { kind: "fatal" };
        }
        if (reviewing) {
          markReview(runDir, n);
          emit("review-generation", { gen: n, stalled: stall.stalled });
        }
        if (triaging) {
          markTriage(runDir, n);
          emit("triage-generation", { gen: n, from: input.n });
        }
        emit("launch", { gen: n, attempt: attempt + 1, from: input.n, cut, model: settings.model, effort: settings.effort ?? null });
        const exit = await launchGeneration({ runDir, run, n, prompt, cut, settings });
        const seen = inspectGeneration(runDir, n, settings.torch_max_chars, settings.torch_max_lines);
        if (seen.kind === "fatal") {
          emit("fatal", { message: seen.message });
          tell(`${prog} stopped: ${seen.message}`);
          return { kind: "fatal" };
        }
        const ending = exit.error ? { how: "launch-error", error: exit.error } : exit.timedOut ? { how: "timeout" } : exit.idleKilled ? { how: "idle-killed" } : { how: "exit", exit: exit.code ?? exit.signal };
        emit("generation-ended", { gen: n, attempt: attempt + 1, ...ending, found: seen.kind, overcap: Boolean(seen.overcap), why: seen.why ?? null, spent: costSoFar(runDir) });
        if (seen.kind !== "none") return seen;
        if (attempt >= settings.retries_per_gen) {
          tell(`${prog} gave up at generation ${n} after ${attempt + 1} attempts`);
          emit("gave-up", { gen: n, attempts: attempt + 1 });
          return { kind: "gave-up" };
        }
        const wait = RETRY_WAITS_MS[Math.min(attempt, RETRY_WAITS_MS.length - 1)];
        emit("retrying", { gen: n, attempt: attempt + 1, seconds: wait / 1000 });
        await waitUnlessStopped(runDir, wait, sleep);
      }
    }

    const costGapClause = () => {
      if (maxCost === null) return "";
      const gaps = generationsWithoutCost(runDir);
      return gaps.length ? `; the $${maxCost} cost budget could not count generation${gaps.length > 1 ? "s" : ""} ${gaps.join(", ")}: cost unavailable` : "";
    };

    const reviewPending = () => {
      if (existsSync(reviewPath(runDir, n - 1))) return true;
      const stall = stallCounts(runDir, n);
      return stall.sinceReview >= settings.stall_review_gens && stall.stalled === stall.sinceReview;
    };

    const boundReached = () => {
      const raise = (flag, unit) => `raise it with ${prog} start ${runDir} ${flag} <${unit}>`;
      if (n > maxGens) {
        return { outcome: "capped", prefix: "chain capped", tellText: `${prog} capped: ${maxGens} generations ran without DONE`, raise: raise("--max-gens", "n"), event: ["capped", { maxGens }] };
      }
      const spent = costSoFar(runDir);
      if (maxCost !== null && spent >= maxCost) {
        const reason = `budget reached, $${spent.toFixed(2)} spent of the $${maxCost} cost budget${costGapClause()}`;
        return { outcome: "budget-reached", prefix: "chain budget reached", tellText: `${prog} stopped after generation ${n - 1}: ${reason}`, raise: raise("--max-cost", "usd"), event: ["budget-reached", { gen: n - 1, reason }] };
      }
      if (stalledGens >= STALL_STOP_GENS && !reviewPending()) {
        const why = checkFailures > 0
          ? `the Done-when check failed ${checkFailures} time${checkFailures > 1 ? "s" : ""} in a row, last exit ${checkFailure.code}; its output is in ${checkFailurePath(runDir)}`
          : `stalled, ${stalledGens} generations in a row moved nothing`;
        const reason = `${why}${costGapClause()}`;
        return { outcome: "stalled", prefix: "chain stalled", tellText: `${prog} stopped after generation ${n - 1}: ${reason}`, event: ["stalled", { gen: n - 1, reason }] };
      }
      return null;
    };

    const stopForBound = (bound) => {
      const body = newestTorch(runDir)?.body;
      const stashed = body && checkFailure ? `${body}\n\n## Last check output (exit ${checkFailure.code})\n${checkFailure.output.trim().slice(-CHECK_OUTPUT_STASH_CHARS)}` : body;
      stashFor(runDir, run, bound.prefix, stashed);
      const gap = bound.outcome === "capped" ? costGapClause() : "";
      tell(`${bound.tellText}${gap}${bound.raise ? `; ${bound.raise}` : ""} (${runDir})`);
      emit(...bound.event);
      return { outcome: bound.outcome, generations: n - 1 };
    };

    const stalledAfter = (body, gen) => {
      if (!isStalledTorch(body)) return 0;
      return blockedState(body) || existsSync(reviewPath(runDir, gen)) ? stalledGens : stalledGens + 1;
    };

    for (;;) {
      const seen = await runOneGeneration();
      if (seen.kind === "bound") return stopForBound(seen.bound);
      if (seen.kind === "stopped") emit("stopped");
      const repeated = seen.kind === "torch" ? repeatedNext(runDir, n, seen.body) : null;
      if (repeated !== null) {
        const { next, launchN } = repeated;
        stashFor(runDir, run, "chain next repeated", seen.body);
        markNextRepeated(runDir, n);
        const shown = next.length > TELL_NEXT_CHARS ? `${next.slice(0, TELL_NEXT_CHARS)}…` : next;
        tell(`${prog} stopped at generation ${n}: Next repeated gen-${launchN}'s with nothing moved: "${shown}" (${runDir})`);
        emit("next-repeated", { gen: n, of: launchN, next, runDir });
        return { outcome: "next-repeated", generations: n };
      }
      const handsOff = seen.kind === "torch" || (seen.kind === "blocked" && blockTriage(runDir, n + 1) === "untriaged");
      if (handsOff) {
        if (n % settings.notify_every_gens === 0) tell(`${prog}: generation ${n} handed off, $${costSoFar(runDir).toFixed(2)} spent`);
        stalledGens = stalledAfter(seen.body, n);
        n += 1;
        checkFailure = null;
        checkFailures = 0;
        clearCheckFailure(runDir);
        continue;
      }
      if (seen.kind === "closed") {
        const reason = closedReason(seen.body);
        writeClosed(runDir, { reason, by: "generation" });
        tell(`${prog} closed at generation ${n}: ${reason.length > TELL_NEXT_CHARS ? `${reason.slice(0, TELL_NEXT_CHARS)}…` : reason} (${runDir})`);
        emit("closed", { gen: n, reason });
        return { outcome: "closed", generations: n };
      }
      if (seen.kind === "blocked") {
        stashFor(runDir, run, "chain blocked", seen.body, undefined, true);
        tell(`${prog} blocked at generation ${n}: ${prog} answer "<text>"${pendingNote(pendingItems(runDir))}`);
        emit("blocked", { gen: n });
        return { outcome: "blocked", generations: n };
      }
      if (seen.kind === "done") {
        const verdict = run.check ? runCheck(run) : { code: 0, output: "" };
        if (verdict.code === 0) {
          clearCheckFailure(runDir);
          stashFor(runDir, run, "chain done", doneRecord(newestTorch(runDir)?.body, n, Boolean(run.check)), "chain-done", true);
          tell(`${prog} done after ${n} generations, $${costSoFar(runDir).toFixed(2)} spent${run.check ? "" : ", Done-when unchecked"}${pendingNote(pendingItems(runDir))}`);
          emit("done", { gen: n, checked: Boolean(run.check) });
          return { outcome: "done", generations: n };
        }
        emit("check-failed", { gen: n, code: verdict.code });
        clearDone(runDir);
        checkFailures += 1;
        checkFailure = verdict;
        saveCheckFailure(runDir, checkFailure);
        if (!existsSync(reviewPath(runDir, n))) stalledGens += 1;
        n += 1;
        continue;
      }
      return { outcome: seen.kind, generations: n };
    }
  } finally {
    releaseDriver(runDir);
  }
}

// ---- commands --------------------------------------------------------------

export function findExecutable(name, pathVar, cwd) {
  for (const dir of pathVar.split(delimiter).filter(Boolean)) {
    const candidate = resolve(cwd, dir, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
}

export function launchDriver(runDir, run, cut, prog = "engram chain") {
  const driverArgs = [process.execPath, CLI_PATH, "start", runDir, ...(cut ? ["--cut", String(cut)] : [])];
  const env = { ...childEnv(runDir), CHAIN_PROG: prog };
  const caffeinate = findExecutable("caffeinate", env.PATH ?? "", run.cwd);
  const [command, args] = caffeinate ? [caffeinate, ["-d", ...driverArgs]] : [driverArgs[0], driverArgs.slice(1)];
  claimDriver(runDir, prog);
  let child;
  try {
    const out = openSync(driverLogPath(runDir), "a");
    child = spawn(command, args, { cwd: run.cwd, env, detached: true, stdio: ["ignore", out, out] });
    closeSync(out);
  } catch (e) {
    releaseDriver(runDir);
    throw e;
  }
  child.unref();
  if (child.pid) writeDriverPid(runDir, child.pid);
  else releaseDriver(runDir);
  return { pid: child.pid, caffeinate: Boolean(caffeinate) };
}

export const detachDriver = (...args) => launchDriver(...args).pid;

export function forwardSignalsToChild(runDir) {
  for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130], ["SIGHUP", 129]]) {
    process.on(signal, () => {
      liveChild?.kill("SIGTERM");
      clearChildPid(runDir);
      releaseDriver(runDir);
      process.exit(code);
    });
  }
}

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const gitFailure = (e) => String(e.stderr || e.message).trim();

const resolveCommit = (root, ref) => {
  const r = spawnSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
};

function resolveWorktreeBase(root, requested) {
  if (requested !== undefined) {
    const sha = requested.startsWith("-") ? null : resolveCommit(root, requested);
    if (!sha) throw new ChainError(`--worktree=${requested}: ${requested} does not resolve to a commit in ${root}`);
    return { ref: requested, sha };
  }
  const sym = spawnSync("git", ["-C", root, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], { encoding: "utf8" });
  const candidates = [];
  if (sym.status === 0 && sym.stdout.trim().startsWith("refs/remotes/")) candidates.push(sym.stdout.trim().slice("refs/remotes/".length));
  candidates.push("main", "master");
  for (const ref of candidates) {
    const full = ref.includes("/") ? `refs/remotes/${ref}` : `refs/heads/${ref}`;
    const sha = resolveCommit(root, full);
    if (sha) return { ref, sha };
  }
  throw new ChainError(`--worktree: no default branch found (looked for origin/HEAD, main, master) in ${root}; pass --worktree=<ref> to choose the base`);
}

export function createWorktree(runDir, requestedRef) {
  const run = readRun(runDir);
  if (run.worktree) throw new ChainError(`${runDir} already has a worktree at ${run.worktree.path}; start it without --worktree`);
  if (logIndexes(runDir).length) throw new ChainError("--worktree only applies before generation 1; this run has already started in the live checkout");
  let root;
  try { root = git(run.cwd, "rev-parse", "--show-toplevel"); }
  catch { throw new ChainError(`--worktree needs ${run.cwd} to be a git repo`); }
  const { ref: baseRef, sha: base } = resolveWorktreeBase(root, requestedRef);
  const slug = basename(runDir);
  const path = join(root, ".worktrees", slug);
  const branch = `chain/${slug}`;
  const subdir = relative(root, realpathSync(run.cwd));
  if (existsSync(path)) throw new ChainError(`--worktree: ${path} already exists`);
  if (spawnSync("git", ["-C", root, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0) throw new ChainError(`--worktree: branch ${branch} already exists`);
  const liveDirty = gitDirty(run.cwd);
  const discard = () => {
    if (existsSync(path)) rmSync(path, { recursive: true, force: true });
    spawnSync("git", ["-C", root, "worktree", "prune"]);
    spawnSync("git", ["-C", root, "branch", "-D", branch], { stdio: "ignore" });
  };
  try { git(root, "worktree", "add", "-b", branch, path, base); }
  catch (e) { discard(); throw new ChainError(`--worktree: git worktree add failed: ${gitFailure(e)}`); }
  if (!existsSync(join(path, subdir))) {
    discard();
    throw new ChainError(`--worktree: ${subdir} is not in ${baseRef} (${base.slice(0, 7)}), so the tree has no ${subdir}; commit it first`);
  }
  let gitignoreAdded = false;
  if (spawnSync("git", ["-C", root, "check-ignore", "-q", join(".worktrees", slug)]).status !== 0) {
    const file = join(root, ".gitignore");
    const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
    try { appendFileSync(file, `${existing && !existing.endsWith("\n") ? "\n" : ""}.worktrees/\n`); }
    catch (e) { discard(); throw new ChainError(`--worktree: could not update ${file}: ${e.message}`); }
    gitignoreAdded = true;
  }
  const worktree = { path: realpathSync(path), branch, base, baseRef, subdir };
  writeRunJson(runDir, { ...run, worktree });
  return { ...worktree, gitignoreAdded, liveDirty, root };
}

export function stopRun(runDir) {
  writeStop(runDir);
  const pid = readChildPid(runDir);
  const signalled = Boolean(pid && processAlive(pid));
  if (signalled) process.kill(pid, "SIGTERM");
  return { pid, signalled };
}

export function closeRun(runDir, reason) {
  const text = typeof reason === "string" ? reason.trim() : "";
  if (!text) throw new ChainError('engram chain close: pass the reason, engram chain close [<run>] --reason "<text>"');
  if (isAutotorch(runDir)) throw new ChainError("an autotorch run ends on its own; there is nothing to close");
  if (runState(runDir) === "live") throw new ChainError("cannot close a live run — engram chain stop it first");
  if (isDone(runDir)) throw new ChainError("the run is DONE; there is nothing to close");
  if (isCleared(runDir)) throw new ChainError("the run is CLEARED; there is nothing to close");
  writeClosed(runDir, { reason: text, by: "user" });
}

// The run is marked CLEARED only after its stashes are gone, so a failed drop leaves it clearable again.
export function clearRun(runDir, { dropStashes = dropSavedTorchesOfRun } = {}) {
  const state = runState(runDir);
  if (state === "live") throw new ChainError("cannot clear a live run — stop it first");
  const dropped = dropStashes(runKeyOf(runDir));
  return typeof dropped?.then === "function" ? dropped.then(() => writeCleared(runDir)) : writeCleared(runDir);
}
