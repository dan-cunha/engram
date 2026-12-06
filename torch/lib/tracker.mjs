import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { configSection, mergeKeys } from "./paths.mjs";

const BRANCH_TIMEOUT_MS = 60000;
const ISSUE_TIMEOUT_MS = 10000;
const MAX_OUT = 4 << 20;
const UNSTARTABLE_CODES = new Set(["ENOENT", "EACCES"]);

const warnedProjectConfigs = new Set();

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const switchesTrackerOff = (command) => command === null || (Array.isArray(command) && command.length === 0);

function warnOnce(projectFile, ignored, message) {
  const key = `${projectFile}\n${JSON.stringify(ignored)}`;
  if (warnedProjectConfigs.has(key)) return;
  warnedProjectConfigs.add(key);
  console.error(`torch: ${projectFile}: ${message}`);
}

const globalCommandUnlessProjectSwitchesOff = (defaults, global, project, files) => {
  const advice = `to switch the tracker off for this project use [] or null; to change the adapter, set it in ${files.global}`;
  if (project !== undefined && !isPlainObject(project)) {
    warnOnce(files.project, project, `tracker in a project config must be an object with a command key, so it is ignored; ${advice}`);
    return mergeKeys(defaults, global, {});
  }
  const { command, ...otherProjectKeys } = project ?? {};
  const section = mergeKeys(defaults, global, otherProjectKeys);
  if (command === undefined) return section;
  if (switchesTrackerOff(command)) return { ...section, command };
  warnOnce(files.project, command, `tracker.command is ignored in a project config; ${advice}`);
  return section;
};

export const trackerConfig = configSection({ key: "tracker", defaults: {}, layer: globalCommandUnlessProjectSwitchesOff });

const RETIRED_BLOCKED_KEYS = { blocked_retire_mr_states: "--settled-review-states", blocked_retire_card_statuses: "--settled-issue-statuses" };
export const stashConfig = configSection({ key: "stash", defaults: {} });

export function retiredBlockedKeyRefusal(cwd) {
  const stash = stashConfig(cwd);
  const key = Object.keys(RETIRED_BLOCKED_KEYS).find((k) => Object.hasOwn(stash, k));
  return key ? `stash.${key} is no longer read; set the adapter flag ${RETIRED_BLOCKED_KEYS[key]} in tracker.command in the global config instead, then remove the key` : null;
}

export function trackerCommand(cwd) {
  const { command } = trackerConfig(cwd);
  return Array.isArray(command) && command.length && command.every((a) => typeof a === "string") ? command : null;
}

function run(command, verb, args, { cwd, input, timeout, spawn = spawnSync }) {
  const r = spawn(command[0], [...command.slice(1), verb, ...args], { cwd, input, encoding: "utf8", timeout, maxBuffer: MAX_OUT });
  const name = command[0];
  if (UNSTARTABLE_CODES.has(r.error?.code)) {
    if (cwd && !existsSync(cwd)) return { failure: `tracker working directory does not exist: ${cwd}` };
    return { failure: `configured tracker command could not be run: ${name} (${r.error.code})` };
  }
  if (r.error) return { failure: `${name}: ${r.error.code === "ETIMEDOUT" ? "timed out" : r.error.message}` };
  if (r.status !== 0) return { failure: `${name} exited ${r.status}: ${(r.stderr || r.stdout || "").trim().split("\n")[0].slice(0, 160)}` };
  try {
    const json = JSON.parse(r.stdout);
    if (json && typeof json === "object" && !Array.isArray(json)) return { json };
  } catch { /* falls through to the one failure */ }
  return { failure: `${name}: non-JSON response` };
}

const NO_TRACKER = { failure: "no tracker configured (tracker.command)" };

const isText = (v) => typeof v === "string" && v !== "";
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isWellFormedRef = (r) => isObject(r) && isText(r.label) && (isText(r.error) || (typeof r.state === "string" && typeof r.settled === "boolean"));
const isWellFormedSettled = ({ missing, refs, reasons }) =>
  Array.isArray(missing) && missing.every((m) => typeof m === "string") && Array.isArray(refs) && refs.every(isWellFormedRef) && isText(reasons?.live) && isText(reasons?.settled);

export function trackerSettled(cwd, text, spawn = spawnSync) {
  const command = trackerCommand(cwd);
  if (!command) return NO_TRACKER;
  const r = run(command, "settled", [], { cwd, input: text, spawn });
  if (r.failure) return r;
  if (!isWellFormedSettled(r.json)) return { failure: `${command[0]}: malformed response` };
  const { missing, refs, reasons } = r.json;
  return { missing, refs, reasons };
}

export function trackerIssue(cwd, root, branch) {
  const command = trackerCommand(cwd);
  if (!command) return null;
  const r = run(command, "issue", [branch], { cwd: root, timeout: ISSUE_TIMEOUT_MS });
  return (!r.failure && isText(r.json.issue) && r.json.issue.trim()) || null;
}

export function trackerBranch(cwd, root, branch) {
  const command = trackerCommand(cwd);
  if (!command) return { issue: null, review: null };
  const r = run(command, "branch", [branch], { cwd: root, timeout: BRANCH_TIMEOUT_MS });
  if (r.failure) return { issue: null, review: null, reviewUnknown: `review lookup failed (${r.failure})` };
  const { issue, review, review_unknown } = r.json;
  return {
    issue: typeof issue === "string" && issue ? issue : null,
    review: typeof review?.line === "string" && review.line ? review : null,
    reviewUnknown: typeof review_unknown === "string" && review_unknown ? review_unknown : null,
  };
}
