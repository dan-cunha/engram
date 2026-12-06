import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import "./shared/herd.js";

const { PEEK_MESSAGE_LIMIT } = globalThis.EngramHerd;

const READ_TIMEOUT_MS = 5000;
const ACTION_TIMEOUT_MS = 30000;
export const PEEK_TIMEOUT_MS = 35000;
const MAXBUFFER_CODE = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
const SESSION_ID = /^[A-Za-z0-9-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const monitorDumpBin = () =>
  process.env.ENGRAM_MONITOR_DUMP_BIN || join(homedir(), "Applications", "Herd.app", "Contents", "MacOS", "monitor-dump");

function execMonitorDump(args, { stdin, timeoutMs }) {
  return new Promise((resolve) => {
    const bin = monitorDumpBin();
    const child = execFile(bin, args, { timeout: timeoutMs, maxBuffer: 8 << 20, encoding: "utf8" }, (err, stdout, stderr) => {
      resolve({ bin, err, stdout: String(stdout || ""), stderr: String(stderr || "").trim() });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin ?? "");
  });
}

function execFailure(r, what) {
  if (r.err.code === "ENOENT") return `monitor-dump not found at ${r.bin}`;
  if (r.err.code === MAXBUFFER_CODE) return `monitor-dump ${what} output too large`;
  if (r.err.killed) return `monitor-dump ${what} timed out`;
  return r.stderr || r.err.message;
}

async function readJson(args, key, label) {
  const r = await execMonitorDump(args, { timeoutMs: READ_TIMEOUT_MS });
  let parsed;
  try { parsed = JSON.parse(r.stdout); } catch {}
  if (parsed && Array.isArray(parsed[key])) return { ok: true, value: parsed };
  if (r.err) return { ok: false, error: execFailure(r, label) };
  return { ok: false, error: `monitor-dump ${args.join(" ")} returned no ${key} array` };
}

export async function readSessions() {
  const r = await readJson(["--json"], "sessions", "sessions");
  if (!r.ok) return { available: false, error: r.error };
  const { light, count, sessions } = r.value;
  return { available: true, light, count, sessions };
}

export async function readPending() {
  const r = await readJson(["pending", "--json"], "requests", "pending");
  return r.ok ? { available: true, requests: r.value.requests } : { available: false, error: r.error };
}

// Mirrors Wave's runAcked: an old monitor-dump falls through to the session dump on unknown subcommands and exits 0.
async function runAcked(args, stdin, timeoutMs = ACTION_TIMEOUT_MS) {
  const label = args[0];
  const r = await execMonitorDump(args, { stdin, timeoutMs });
  let ack;
  try { ack = JSON.parse(r.stdout.trim()); } catch {}
  if (typeof ack?.ok === "boolean") {
    return ack.ok ? { ok: true, ack } : { ok: false, error: ack.error || `monitor-dump ${label} failed` };
  }
  if (r.err) return { ok: false, error: execFailure(r, label) };
  return { ok: false, error: "Herd.app is out of date" };
}

export function validateAnswer(answer) {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return { error: "answer must be an object" };
  if (answer.kind === "allow") return { value: { kind: "allow" } };
  if (answer.kind === "deny") {
    if (answer.message !== undefined && typeof answer.message !== "string") return { error: "deny message must be a string" };
    return { value: answer.message === undefined ? { kind: "deny" } : { kind: "deny", message: answer.message } };
  }
  if (answer.kind === "answers") {
    const a = answer.answers;
    if (!a || typeof a !== "object" || Array.isArray(a) || !Object.keys(a).length || !Object.values(a).every((v) => typeof v === "string")) {
      return { error: "answers must be a non-empty object of question text to option label" };
    }
    return { value: { kind: "answers", answers: a } };
  }
  return { error: "answer.kind must be allow, deny, or answers" };
}

export const isRequestId = (v) => typeof v === "string" && UUID.test(v);
export const isSessionId = (v) => typeof v === "string" && SESSION_ID.test(v);
export const isPid = (v) => Number.isInteger(v) && v > 0;

export const answerRequest = (requestId, answer) => runAcked(["answer", requestId], JSON.stringify(answer));
export const sendToPid = (pid, text) => runAcked(["send", String(pid), "-"], text);
const peeksInFlight = new Map();
export function peekSession(sessionId) {
  const inflight = peeksInFlight.get(sessionId);
  if (inflight) return inflight;
  const p = runAcked(["peek", sessionId, "--limit", String(PEEK_MESSAGE_LIMIT)], undefined, PEEK_TIMEOUT_MS)
    .finally(() => peeksInFlight.delete(sessionId));
  peeksInFlight.set(sessionId, p);
  return p;
}
export const jumpToPid = (pid) => runAcked(["jump", String(pid)]);

function singleFlight(read, ttlMs) {
  let cached = null, inflight = null, generation = 0;
  const get = () => {
    if (cached && Date.now() - cached.at < ttlMs) return Promise.resolve(cached.value);
    if (inflight) return inflight;
    const started = generation;
    const p = read()
      .then((value) => { if (started === generation) cached = { at: Date.now(), value }; return value; })
      .finally(() => { if (inflight === p) inflight = null; });
    inflight = p;
    return p;
  };
  const invalidate = () => { generation++; cached = null; inflight = null; };
  return { get, invalidate };
}

export function cachedHerdReads({ sessionsTtlMs = 1000, pendingTtlMs = 400 } = {}) {
  const sessions = singleFlight(readSessions, sessionsTtlMs);
  const pending = singleFlight(readPending, pendingTtlMs);
  return {
    sessions: sessions.get,
    pending: pending.get,
    invalidate: () => { sessions.invalidate(); pending.invalidate(); },
  };
}
