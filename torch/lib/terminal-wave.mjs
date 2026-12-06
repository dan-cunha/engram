import { accessSync, constants } from "node:fs";
import { join, delimiter } from "node:path";
import { homedir } from "node:os";
import { execFile, spawnSync } from "node:child_process";

const APP_SUPPORT_WSH_FALLBACKS = ["waveterm-herd", "waveterm"].map((dir) => join(homedir(), "Library", "Application Support", dir, "bin", "wsh"));
const PROBE_TIMEOUT_MS = 5000;
const PANE_COMMAND_TIMEOUT_MS = 15000;
const PANELESS_TIMEOUT_MS = 10000;

export function findWsh(env = process.env) {
  const candidates = [...(env.PATH ?? "").split(delimiter).filter(Boolean).map((d) => join(d, "wsh")), ...APP_SUPPORT_WSH_FALLBACKS];
  return candidates.find((c) => {
    try { accessSync(c, constants.X_OK); return true; } catch { return false; }
  }) ?? null;
}

function supportsSendinput(wsh, env) {
  return spawnSync(wsh, ["sendinput", "--help"], { env, stdio: "ignore", timeout: PROBE_TIMEOUT_MS }).status === 0;
}

export function findPane(env = process.env) {
  if (!env.WAVETERM_BLOCKID || env.TMUX) return null;
  const wsh = findWsh(env);
  return wsh && supportsSendinput(wsh, env) ? { wsh, block: env.WAVETERM_BLOCKID } : null;
}

function runInPane({ wsh }, args, timeout) {
  return new Promise((resolve) => {
    execFile(wsh, args, { maxBuffer: 256 * 1024 * 1024, timeout }, (err, stdout) => resolve(err ? null : stdout));
  });
}

export const readPaneText = (pane) => runInPane(pane, ["termscrollback", "-b", pane.block], PANE_COMMAND_TIMEOUT_MS);

export async function typeText(pane, text) {
  return (await runInPane(pane, ["sendinput", "-b", pane.block, text], PANE_COMMAND_TIMEOUT_MS)) !== null;
}

export async function pressEnter(pane) {
  return (await runInPane(pane, ["sendinput", "-b", pane.block, "\\r"], PANE_COMMAND_TIMEOUT_MS)) !== null;
}

export async function notifyPane(pane, message, { title, timeoutMs = PANE_COMMAND_TIMEOUT_MS } = {}) {
  const titleArgs = title ? ["-t", title] : [];
  return (await runInPane(pane, ["notify", message, ...titleArgs, "-b", pane.block], timeoutMs)) !== null;
}

export async function badgePane(pane, { timeoutMs = PANE_COMMAND_TIMEOUT_MS } = {}) {
  return (await runInPane(pane, ["badge", "-b", pane.block], timeoutMs)) !== null;
}

function runPaneless(args) {
  const result = spawnSync("wsh", args, { stdio: "ignore", timeout: PANELESS_TIMEOUT_MS });
  return !result.error && result.status === 0;
}

export const notifyFromAnywhere = (message) => runPaneless(["notify", message]);
export const badgeFromAnywhere = () => runPaneless(["badge"]);
