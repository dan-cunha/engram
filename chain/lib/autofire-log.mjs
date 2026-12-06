import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configDir } from "./paths.mjs";

export const MAX_LOG_BYTES = 256 * 1024;

export const decisionsLogPath = () => join(configDir(), "engram-autofire-log", "decisions.jsonl");

function keepNewestHalf(path) {
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const kept = [];
  let bytes = 0;
  for (let i = lines.length - 1; i >= 0 && bytes + lines[i].length + 1 <= MAX_LOG_BYTES / 2; i--) {
    kept.unshift(lines[i]);
    bytes += lines[i].length + 1;
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, kept.length ? kept.join("\n") + "\n" : "");
  renameSync(tmp, path);
}

export function appendDecisionLog(record, path = decisionsLogPath()) {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n");
  } catch { return false; }
  try { if (statSync(path).size > MAX_LOG_BYTES) keepNewestHalf(path); } catch {}
  return true;
}

export const logHookError = (error, context = {}) =>
  appendDecisionLog({ ...context, decision: "error", error: error?.message ?? String(error), at: String(error?.stack ?? "").split("\n")[1]?.trim() ?? null });
