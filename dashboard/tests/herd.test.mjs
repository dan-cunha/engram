import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { serve } from "../lib/server.mjs";
import { peekSession, PEEK_TIMEOUT_MS } from "../lib/herd.mjs";

const REQ_ID = "3F2504E0-4F89-41D3-9A0C-0305E82C3301";
const SESSIONS = { light: "green", count: 1, sessions: [{ group: "running", kind: "claude", label: "engram", repoRoot: null, branch: "main", lastActivityMs: null, startedAtMs: null, waveBlockId: null, chainRun: null, pid: 4242, canReceiveMessages: true }] };
const PENDING = { requests: [{ requestId: REQ_ID, sessionId: "s1", toolName: "Bash", toolInputJSON: "{\"command\":\"ls\"}", createdAt: 1763500000.5 }] };

async function boot({ stdout = "", exit = 0, stub = true, pending = null, stderr = "", big = false, delay = 0 } = {}) {
  const base = mkdtempSync(join(tmpdir(), "engram-herd-"));
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const record = join(base, "calls.log");
  const bin = join(base, "monitor-dump");
  const body = join(base, "stdout.txt");
  const pendingBody = join(base, "pending.txt");
  writeFileSync(body, typeof stdout === "string" ? stdout : JSON.stringify(stdout));
  writeFileSync(pendingBody, JSON.stringify(pending));
  const emit = big ? "head -c 9000000 /dev/zero | tr '\\0' a" : `cat "${body}"`;
  writeFileSync(bin, `#!/bin/sh
printf '%s\\nSTDIN:%s\\n' "ARGV:$*" "$(cat)" >> "${record}"
if [ "$1" = pending ] && [ -s "${pendingBody}" ] && [ "$(cat "${pendingBody}")" != "null" ]; then cat "${pendingBody}"; exit 0; fi
echo ${JSON.stringify(stderr)} >&2
${delay ? `sleep ${delay}\n` : ""}${emit}
exit ${exit}
`);
  chmodSync(bin, 0o755);
  const saved = { bin: process.env.ENGRAM_MONITOR_DUMP_BIN, cfg: process.env.CLAUDE_CONFIG_DIR };
  process.env.ENGRAM_MONITOR_DUMP_BIN = stub ? bin : join(base, "nope");
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  const { port, token, server } = await new Promise((res) => {
    const server = serve({ cwd: proj, port: 0, onListen: ({ port, token }) => res({ port, token, server }) });
  });
  const call = async (path, opts = {}) => {
    const headers = { "content-type": "application/json" };
    if (opts.token !== false) headers["x-engram-token"] = token;
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: opts.method || "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const raw = async (path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-engram-token": token }, body });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const calls = () => (existsSync(record) ? readFileSync(record, "utf8") : "");
  const stop = () => {
    server.closeAllConnections();
    server.close();
    for (const [k, v] of [["ENGRAM_MONITOR_DUMP_BIN", saved.bin], ["CLAUDE_CONFIG_DIR", saved.cfg]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(base, { recursive: true, force: true });
  };
  return { call, raw, calls, stop };
}

test("sessions passes the monitor-dump rows through", async () => {
  const s = await boot({ stdout: SESSIONS });
  const r = await s.call("/api/herd/sessions");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { available: true, ...SESSIONS });
  assert.match(s.calls(), /^ARGV:--json$/m);
  s.stop();
});

test("sessions passes the untitled flag through", async () => {
  const stdout = { ...SESSIONS, sessions: [{ ...SESSIONS.sessions[0], untitled: true }, { ...SESSIONS.sessions[0], pid: 4243, untitled: false }] };
  const s = await boot({ stdout });
  const r = await s.call("/api/herd/sessions");
  assert.deepEqual(r.json.sessions.map((x) => x.untitled), [true, false]);
  s.stop();
});

test("pending passes the requests through", async () => {
  const s = await boot({ stdout: PENDING });
  const r = await s.call("/api/herd/pending");
  assert.deepEqual(r.json, { available: true, ...PENDING });
  assert.match(s.calls(), /^ARGV:pending --json$/m);
  s.stop();
});

test("a missing binary reports available:false", async () => {
  const s = await boot({ stub: false });
  for (const path of ["/api/herd/sessions", "/api/herd/pending"]) {
    const r = await s.call(path);
    assert.equal(r.status, 200);
    assert.equal(r.json.available, false);
    assert.match(r.json.error, /monitor-dump not found/);
  }
  s.stop();
});

test("pending output without a requests array reports available:false", async () => {
  const s = await boot({ stdout: { light: "green", count: 0, sessions: [] } });
  const r = await s.call("/api/herd/pending");
  assert.equal(r.status, 200);
  assert.equal(r.json.available, false);
  assert.match(r.json.error, /no requests array/);
  s.stop();
});

test("answer forwards the requestId as argv and the validated answer as stdin", async () => {
  const s = await boot({ stdout: { ok: true }, pending: { requests: [{ requestId: REQ_ID.toLowerCase(), toolName: "AskUserQuestion" }] } });
  const answers = { "Which one?": "Option A" };
  const cases = [
    [{ kind: "allow" }, { kind: "allow" }],
    [{ kind: "deny", message: "not now" }, { kind: "deny", message: "not now" }],
    [{ kind: "deny", junk: 1 }, { kind: "deny" }],
    [{ kind: "answers", answers }, { kind: "answers", answers }],
  ];
  for (const [answer, forwarded] of cases) {
    const r = await s.call("/api/herd/answer", { method: "POST", body: { requestId: REQ_ID, answer } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
    assert.ok(s.calls().includes(`ARGV:answer ${REQ_ID}\nSTDIN:${JSON.stringify(forwarded)}\n`), JSON.stringify(forwarded));
  }
  s.stop();
});

test("send and jump forward pid and text", async () => {
  const s = await boot({ stdout: { ok: true } });
  assert.equal((await s.call("/api/herd/send", { method: "POST", body: { pid: 4242, text: "keep going" } })).status, 200);
  assert.ok(s.calls().includes("ARGV:send 4242 -\nSTDIN:keep going\n"));
  assert.equal((await s.call("/api/herd/jump", { method: "POST", body: { pid: 4242 } })).status, 200);
  assert.ok(s.calls().includes("ARGV:jump 4242\n"));
  s.stop();
});

test("invalid input is a 400 and never runs the binary", async () => {
  const s = await boot({ stdout: { ok: true } });
  const post = (path, body) => s.call(path, { method: "POST", body });
  const bad = [
    ["/api/herd/answer", { requestId: REQ_ID, answer: { kind: "maybe" } }],
    ["/api/herd/answer", { requestId: REQ_ID, answer: { kind: "deny", message: 5 } }],
    ["/api/herd/answer", { requestId: REQ_ID, answer: { kind: "answers", answers: { q: 1 } } }],
    ["/api/herd/answer", { requestId: REQ_ID, answer: { kind: "answers" } }],
    ["/api/herd/answer", { requestId: REQ_ID, answer: { kind: "answers", answers: {} } }],
    ["/api/herd/answer", { requestId: REQ_ID }],
    ["/api/herd/answer", { requestId: "not-a-uuid", answer: { kind: "allow" } }],
    ["/api/herd/answer", { requestId: `${REQ_ID}; rm -rf`, answer: { kind: "allow" } }],
    ["/api/herd/send", { pid: 0, text: "hi" }],
    ["/api/herd/send", { pid: -3, text: "hi" }],
    ["/api/herd/send", { pid: 1.5, text: "hi" }],
    ["/api/herd/send", { pid: "42", text: "hi" }],
    ["/api/herd/send", { pid: 42, text: "   " }],
    ["/api/herd/jump", { pid: "abc" }],
    ["/api/herd/jump", {}],
  ];
  for (const [path, body] of bad) {
    const r = await post(path, body);
    assert.equal(r.status, 400, `${path} ${JSON.stringify(body)}`);
    assert.equal(r.json.ok, false);
  }
  assert.equal(s.calls(), "", "binary never invoked");
  s.stop();
});

test("an ok:false ack becomes a 502 carrying its error", async () => {
  const s = await boot({ stdout: { ok: false, error: "no such request" }, exit: 1 });
  const r = await s.call("/api/herd/answer", { method: "POST", body: { requestId: REQ_ID, answer: { kind: "allow" } } });
  assert.equal(r.status, 502);
  assert.deepEqual(r.json, { ok: false, error: "no such request" });
  s.stop();
});

test("non-JSON stdout with exit 0 means Herd.app is out of date", async () => {
  const s = await boot({ stdout: "Sessions: 3\n" });
  const r = await s.call("/api/herd/jump", { method: "POST", body: { pid: 4242 } });
  assert.equal(r.status, 502);
  assert.deepEqual(r.json, { ok: false, error: "Herd.app is out of date" });
  s.stop();
});

test("a missing binary on an action is a 502", async () => {
  const s = await boot({ stub: false });
  const r = await s.call("/api/herd/jump", { method: "POST", body: { pid: 4242 } });
  assert.equal(r.status, 502);
  assert.match(r.json.error, /monitor-dump not found/);
  s.stop();
});

test("herd routes need the session token", async () => {
  const s = await boot({ stdout: SESSIONS });
  for (const [path, method] of [["/api/herd/sessions", "GET"], ["/api/herd/pending", "GET"], ["/api/herd/jump", "POST"]]) {
    const r = await s.call(path, { method, token: false, body: method === "POST" ? { pid: 1 } : undefined });
    assert.equal(r.status, 403);
  }
  assert.equal(s.calls(), "");
  s.stop();
});

test("answers are refused unless the pending request is an AskUserQuestion", async () => {
  const answer = { kind: "answers", answers: { "Which?": "A" } };
  const other = "11111111-1111-4111-8111-111111111111";
  const s = await boot({ stdout: { ok: true }, pending: PENDING });
  const bash = await s.call("/api/herd/answer", { method: "POST", body: { requestId: REQ_ID, answer } });
  assert.equal(bash.status, 400);
  assert.match(bash.json.error, /AskUserQuestion/);
  const missing = await s.call("/api/herd/answer", { method: "POST", body: { requestId: other, answer } });
  assert.equal(missing.status, 409);
  assert.ok(!s.calls().includes("ARGV:answer"), "answer never invoked");
  const allow = await s.call("/api/herd/answer", { method: "POST", body: { requestId: REQ_ID, answer: { kind: "allow" } } });
  assert.equal(allow.status, 200);
  assert.ok(s.calls().includes(`ARGV:answer ${REQ_ID}`), "allow needs no lookup");
  s.stop();
});

test("concurrent and back-to-back reads share one spawn; an action invalidates the cache", async () => {
  const s = await boot({ stdout: SESSIONS });
  const spawns = () => s.calls().split("\n").filter((l) => l === "ARGV:--json").length;
  await Promise.all([s.call("/api/herd/sessions"), s.call("/api/herd/sessions"), s.call("/api/herd/sessions")]);
  await s.call("/api/herd/sessions");
  assert.equal(spawns(), 1);
  await s.call("/api/herd/jump", { method: "POST", body: { pid: 4242 } });
  await s.call("/api/herd/sessions");
  assert.equal(spawns(), 2);
  s.stop();
});

test("a non-zero exit with non-JSON stdout reports the exec error, not out-of-date", async () => {
  const s = await boot({ stdout: "boom", exit: 3, stderr: "permission denied" });
  const r = await s.call("/api/herd/jump", { method: "POST", body: { pid: 4242 } });
  assert.equal(r.status, 502);
  assert.match(r.json.error, /permission denied/);
  assert.doesNotMatch(r.json.error, /out of date/);
  s.stop();
});

test("output over the buffer limit is reported as too large, not a timeout", async () => {
  const s = await boot({ big: true });
  const read = await s.call("/api/herd/sessions");
  assert.equal(read.json.available, false);
  assert.match(read.json.error, /too large/);
  const act = await s.call("/api/herd/jump", { method: "POST", body: { pid: 4242 } });
  assert.equal(act.status, 502);
  assert.match(act.json.error, /too large/);
  s.stop();
});

test("a malformed body reports the real parse error on herd and work routes", async () => {
  const s = await boot({ stdout: { ok: true } });
  for (const path of ["/api/herd/jump", "/api/work/action"]) {
    const bad = await s.raw(path, "{nope");
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, "body is not JSON");
    const arr = await s.raw(path, "[1]");
    assert.equal(arr.status, 400);
    assert.equal(arr.json.error, "body must be a JSON object");
  }
  assert.equal(s.calls(), "");
  s.stop();
});

const SID = "3F2504E0-4F89-41D3-9A0C-0305E82C3302";
const SESSION_SHORT = "e3b0c442-98fc";
const PEEK = { ok: true, messages: [{ role: "user", text: "hi", at: "2026-11-18T10:00:00Z" }, { role: "assistant", text: "hello" }] };

test("peek runs the binary with the session id and Wave's six-message limit and returns the messages", async () => {
  const s = await boot({ stdout: PEEK });
  const r = await s.call(`/api/herd/peek/${SID}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, PEEK);
  assert.ok(s.calls().includes(`ARGV:peek ${SID} --limit 6\n`));
  s.stop();
});

test("peek ignores a query string, so a limit cannot change the argv", async () => {
  const s = await boot({ stdout: PEEK });
  const r = await s.call(`/api/herd/peek/${SESSION_SHORT}?limit=99`);
  assert.equal(r.status, 200);
  assert.ok(s.calls().includes(`ARGV:peek ${SESSION_SHORT} --limit 6\n`));
  assert.equal(s.calls().includes("99"), false);
  s.stop();
});

test("peek accepts monitor-dump's session id charset, not just UUIDs", async () => {
  const s = await boot({ stdout: PEEK });
  for (const id of [SESSION_SHORT, SID.toLowerCase(), "s7"]) {
    assert.equal((await s.call(`/api/herd/peek/${id}`)).status, 200, id);
    assert.ok(s.calls().includes(`ARGV:peek ${id} --limit 6\n`), id);
  }
  s.stop();
});

test("peek rejects a session id outside [A-Za-z0-9-] with a 400 and never runs the binary", async () => {
  const s = await boot({ stdout: PEEK });
  for (const id of ["a_b", "a.b", "a%20b", "a;ls", "a%2Fb", "%E2%9C%93"]) {
    const r = await s.call(`/api/herd/peek/${id}`);
    assert.equal(r.status, 400, id);
    assert.equal(r.json.ok, false, id);
    assert.match(r.json.error, /letters, digits and hyphens/, id);
  }
  assert.equal(s.calls(), "", "binary never invoked");
  s.stop();
});

test("peek with no session id or a trailing segment is a 404 and never runs the binary", async () => {
  const s = await boot({ stdout: PEEK });
  for (const path of ["/api/herd/peek/", "/api/herd/peek", `/api/herd/peek/${SID}/extra`]) {
    assert.equal((await s.call(path)).status, 404, path);
  }
  assert.equal((await s.call(`/api/herd/peek/${SID}`, { method: "POST", body: {} })).status, 404);
  assert.equal(s.calls(), "", "binary never invoked");
  s.stop();
});

test("concurrent peeks of one session share a single spawn, with no cache afterwards", async () => {
  const s = await boot({ stdout: PEEK, delay: 0.4 });
  const spawns = () => s.calls().split("\n").filter((l) => l.startsWith("ARGV:peek")).length;
  const burst = await Promise.all([1, 2, 3].map(() => s.call(`/api/herd/peek/${SID}`)));
  assert.deepEqual(burst.map((r) => r.status), [200, 200, 200]);
  burst.forEach((r) => assert.deepEqual(r.json, PEEK));
  assert.equal(spawns(), 1);
  await s.call(`/api/herd/peek/${SID}`);
  assert.equal(spawns(), 2);
  s.stop();
});

test("concurrent peeks of different sessions each spawn", async () => {
  const s = await boot({ stdout: PEEK, delay: 0.4 });
  await Promise.all([`/api/herd/peek/${SID}`, `/api/herd/peek/${SESSION_SHORT}`].map((p) => s.call(p)));
  assert.equal(s.calls().split("\n").filter((l) => l.startsWith("ARGV:peek")).length, 2);
  s.stop();
});

test("peek runs with Wave's 35 second timeout", async (t) => {
  assert.equal(PEEK_TIMEOUT_MS, 35000);
  const execFile = t.mock.method(childProcess, "execFile", (_bin, _args, _opts, done) => {
    done(null, JSON.stringify(PEEK), "");
    return { stdin: { on() {}, end() {} } };
  });
  syncBuiltinESMExports();
  t.after(() => { execFile.mock.restore(); syncBuiltinESMExports(); });
  assert.equal((await peekSession("timeout-check")).ok, true);
  assert.equal(execFile.mock.calls[0].arguments[2].timeout, 35000);
});

test("peek ok:false becomes a 502 carrying its error, a missing binary too", async () => {
  const s = await boot({ stdout: { ok: false, error: "transcript not found for session x" }, exit: 1 });
  const r = await s.call(`/api/herd/peek/${SID}`);
  assert.equal(r.status, 502);
  assert.deepEqual(r.json, { ok: false, error: "transcript not found for session x" });
  s.stop();
  const gone = await boot({ stub: false });
  const g = await gone.call(`/api/herd/peek/${SID}`);
  assert.equal(g.status, 502);
  assert.match(g.json.error, /monitor-dump not found/);
  gone.stop();
});

test("peek needs the session token", async () => {
  const s = await boot({ stdout: PEEK });
  assert.equal((await s.call(`/api/herd/peek/${SID}`, { token: false })).status, 403);
  assert.equal(s.calls(), "");
  s.stop();
});
