// Work tab — runs each configured provider command and joins the runs it reports to chain runs on disk.
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { commandFailure } from "./cmd-failure.mjs";
import { globalStoreDir, requireGlobalStoreDir } from "./app-store-dirs.mjs";
import { dashboardConfig, commandProviders, workProviders, cachedWork } from "./work-read.mjs";

export { commandProviders, workProviders, cachedWork };

const isText = (v) => typeof v === "string" && v.trim() !== "";
const isCommand = (v) => Array.isArray(v) && v.length > 0 && v.every(isText);
const lines = (v) => Array.isArray(v) && v.every((l) => typeof l === "string") ? v.join("\n") : v;

const FIELD_NAME = /^[a-z][a-z0-9-]*$/;
const goodRegex = (v) => { try { new RegExp(v); return true; } catch { return false; } };

function starterFields(list) {
  return (Array.isArray(list) ? list : [])
    .filter((f) => f && FIELD_NAME.test(f.name) && isText(f.label) && (f.match === undefined || (isText(f.match) && goodRegex(f.match))))
    .map((f) => ({ name: f.name, type: f.type === "checkbox" ? "checkbox" : "text", label: f.label, placeholder: f.placeholder || "", match: f.match || null }));
}

export function chainStarters(cwd) {
  const list = dashboardConfig(cwd).starters;
  return (Array.isArray(list) ? list : [])
    .map((s) => s && typeof s === "object" ? { ...s, torch: lines(s.torch) } : null)
    .filter((s) => s && isText(s.name) && isText(s.match) && (isCommand(s.command) || (isText(s.goal) && isText(s.torch)))
      && (s.check === undefined || isText(s.check)) && (s.cwd === undefined || isAbsolute(String(s.cwd))) && (s.prepare === undefined || isCommand(s.prepare))
      && (s.max_gens === undefined || (Number.isInteger(s.max_gens) && s.max_gens > 0)))
    .map((s) => ({ name: s.name, input: s.input || "Input", placeholder: s.placeholder || "", match: s.match, command: isCommand(s.command) ? s.command : null, goal: s.goal || null, torch: s.torch || null, check: s.check || null, title: s.title || null, max_gens: s.max_gens, cwd: s.cwd || null, fields: starterFields(s.fields), prepare: isCommand(s.prepare) ? s.prepare : null }));
}

// Filled fields reach the prepare command as flags: a ticked checkbox as --name, a text field as --name value.
function prepareArgs(s, given, fill) {
  const args = [];
  for (const f of s.fields || []) {
    const v = given?.[f.name];
    if (f.type === "checkbox") { if (v === true) args.push(`--${f.name}`); continue; }
    const text = typeof v === "string" ? v.trim() : "";
    if (!text) continue;
    if (f.match && !new RegExp(f.match).test(text)) return { error: `${f.label} must look like ${f.placeholder || f.match}` };
    args.push(`--${f.name}`, text);
  }
  return { prepare: s.prepare && args.length ? [...s.prepare.map(fill), ...args] : null };
}

// The match regex is the only part of the typed input that reaches the goal, torch, shell check, and command.
export function fillStarter(s, typed, given = {}) {
  let re;
  try { re = new RegExp(s.match); } catch { return { error: `starter "${s.name}" has a bad match pattern` }; }
  const m = re.exec(String(typed || ""));
  if (!m) return { error: `no ${s.input} in that input` };
  const value = m[1] ?? m[0];
  const fill = (t) => t && lines(t).replace(/\{\{input\}\}/g, value);
  const p = prepareArgs(s, given, fill);
  if (p.error) return p;
  const prepare = p.prepare ? { prepare: p.prepare } : {};
  if (s.command) return { value, command: s.command.map(fill), ...prepare };
  return { ...prepare, value, goal: fill(s.goal), torch: fill(s.torch), check: fill(s.check), name: fill(s.title), maxGens: Number.isInteger(s.max_gens) && s.max_gens > 0 ? s.max_gens : null };
}

const DISMISS_KEEP_MS = 30 * 864e5;
const DISMISSED_FILE = "dismissed.json";

// Queue rows hidden from the Work tab: item key -> the item's last-activity ms when it was dismissed.
export function readDismissed() {
  const dir = globalStoreDir();
  if (!dir) return {};
  try {
    const o = JSON.parse(readFileSync(join(dir, DISMISSED_FILE), "utf8"));
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch { return {}; }
}

export function setDismissed(changes, now = Date.now()) {
  const dir = requireGlobalStoreDir();
  const all = readDismissed();
  for (const [k, v] of Object.entries(changes || {})) {
    if (typeof k !== "string" || !k || k.length > 1024) continue;
    if (v === null) delete all[k];
    else if (Number.isFinite(v)) all[k] = v;
  }
  for (const [k, v] of Object.entries(all)) if (!Number.isFinite(v) || now - v > DISMISS_KEEP_MS) delete all[k];
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, DISMISSED_FILE), JSON.stringify(all));
  return all;
}

const ACTION_TIMEOUT_MS = 120000;
const ACTION_MAX_OUT = 1 << 20;
const ACTION_MAX_ARG = 1024;
const ACTION_TAIL = 8;

// Runs one action a work source declares: the arg is a single argv element and must match the action's own pattern.
export function runWorkAction(cwd, { source, action, arg } = {}, role = "admin") {
  const src = workProviders(cwd).find((p) => p.name === source);
  const a = src && Object.hasOwn(src.actions, action) ? src.actions[action] : null;
  if (role === "team" && !a?.team) return Promise.resolve({ status: 404, body: { ok: false, error: "not found" } });
  if (!src) return Promise.resolve({ status: 404, body: { ok: false, error: `no work source named ${source}` } });
  if (!a) return Promise.resolve({ status: 404, body: { ok: false, error: `${source} declares no action ${action}` } });
  if (typeof arg !== "string" || !arg || arg.length > ACTION_MAX_ARG || arg.startsWith("-") || !new RegExp(a.arg).test(arg)) {
    return Promise.resolve({ status: 400, body: { ok: false, error: `bad argument for ${action}` } });
  }
  return new Promise((resolve) => {
    execFile(a.command[0], [...a.command.slice(1), arg], { cwd, timeout: ACTION_TIMEOUT_MS, maxBuffer: ACTION_MAX_OUT, encoding: "utf8" }, (err, stdout, stderr) => {
      const out = String(stdout || "").trim().split("\n").filter(Boolean).slice(-ACTION_TAIL);
      if (!err) return resolve({ status: 200, body: { ok: true, output: out } });
      const f = commandFailure({ stderr, stdoutTail: out.at(-1), err });
      if (f.detail) console.error(`engram dashboard: ${source} ${action} failed: ${f.error}\n${f.detail}`);
      resolve({ status: 409, body: { ok: false, error: f.error } });
    });
  });
}
