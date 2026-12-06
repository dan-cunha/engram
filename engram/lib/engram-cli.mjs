import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_PATH = join(dirname(fileURLToPath(import.meta.url)), "cli.mjs");
process.env.ENGRAM_CLI = CLI_PATH;
const ENGRAM_MAX_BUFFER = 64 << 20;
const ENGRAM_TIMEOUT_MS = 30000;

function engramFailure(command, err, stderr, timeoutMs) {
  if (err.code === "ENOENT") return "project directory missing";
  if (err.killed || err.code === "ETIMEDOUT") return `dashboard ${command} timed out after ${timeoutMs / 1000}s`;
  const lines = String(stderr || "").split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /^\w*Error\b.*:/.test(l)) ?? lines[0] ?? err.message;
}

// The child resolves symlinks in its own cwd; ENGRAM_SERVER_CWD keeps the path the caller was given.
// timeoutMs 0 means no kill: a write killed halfway (a refine that moves stores) would leave the record in both.
const spawnOptions = (cwd, timeoutMs) => ({
  cwd, env: { ...process.env, ENGRAM_SERVER_CWD: cwd }, maxBuffer: ENGRAM_MAX_BUFFER,
  timeout: timeoutMs, killSignal: "SIGKILL", encoding: "utf8",
});

export function existingDir(dir) {
  let candidate = resolve(dir);
  while (!existsSync(candidate)) {
    const parent = dirname(candidate);
    if (parent === candidate) return homedir();
    candidate = parent;
  }
  return candidate;
}

const noJson = (command, status, signal) => new Error(`dashboard ${command} printed no JSON (${signal ? `killed by ${signal}` : `exit ${status}`})`);

export function runEngram(cwd, args, input = "", timeoutMs = ENGRAM_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [CLI_PATH, ...args], spawnOptions(cwd, timeoutMs), (err, stdout, stderr) => {
      if (err && (err.code === "ENOENT" || err.killed)) return reject(new Error(engramFailure(args[0], err, stderr, timeoutMs)));
      try { resolve(JSON.parse(stdout)); } catch {
        reject(new Error(engramFailure(args[0], noJson(args[0], child.exitCode, child.signalCode), stderr, timeoutMs)));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// Callers that ask the same question while a child is still running share its answer instead of starting another child.
export function shareInFlight(inFlight, key, start) {
  if (!inFlight.has(key)) inFlight.set(key, start().finally(() => inFlight.delete(key)));
  return inFlight.get(key);
}

export function runEngramSync(cwd, args, input = "", timeoutMs = ENGRAM_TIMEOUT_MS) {
  const r = spawnSync(process.execPath, [CLI_PATH, ...args], { ...spawnOptions(cwd, timeoutMs), input });
  if (r.error) throw new Error(engramFailure(args[0], r.error, r.stderr, timeoutMs));
  try { return JSON.parse(r.stdout); } catch {
    throw new Error(engramFailure(args[0], noJson(args[0], r.status, r.signal), r.stderr, timeoutMs));
  }
}
