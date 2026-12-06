// How a failed provider, starter or action command is reduced to the line a card shows. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { commandFailure, summarizeStderr } from "../lib/cmd-failure.mjs";

const DUMP = [
  "file:///Users/x/my-watcher/lib/dash.mjs:42",
  "  const n = rows.length;",
  "                  ^",
  "",
  "TypeError: Cannot read properties of undefined (reading 'length')",
  "    at render (file:///Users/x/my-watcher/lib/dash.mjs:42:19)",
  "    at async main (file:///Users/x/my-watcher/bin/my-watcher:9:3)",
  "",
  "Node.js v22.22.0",
].join("\n");

const run = (argv) => new Promise((resolve) => {
  execFile(argv[0], argv.slice(1), { encoding: "utf8" }, (err, stdout, stderr) => resolve({ err, stdout, stderr }));
});
const node = (code) => run([process.execPath, "-e", code]);

test("a Node fatal dump summarizes to the error line, not the version banner, and keeps the whole stderr", () => {
  const f = commandFailure({ stderr: `${DUMP}\n`, err: { code: 1, message: "Command failed: my-watcher dashboard" } });
  assert.equal(f.error, "TypeError: Cannot read properties of undefined (reading 'length')");
  assert.equal(f.detail, DUMP);
});

test("a real Node process dying on an uncaught exception summarizes to its error line", async () => {
  const { err, stderr } = await node("const rows = undefined; rows.length");
  assert.match(stderr, /Node\.js v\d+/);
  const f = commandFailure({ stderr, err });
  assert.match(f.error, /^TypeError: Cannot read properties of undefined/);
  assert.match(f.detail, /Node\.js v\d+/);
});

test("uncaught non-Error throws, error codes in brackets and custom Error classes are picked up", () => {
  assert.equal(summarizeStderr("[eval]:1\nthrow 'x'\n^\n\nUncaught 'x'\n(Use `node --trace-uncaught ...`)\n\nNode.js v22.22.0"), "Uncaught 'x'");
  assert.equal(summarizeStderr("noise\nError [ERR_MODULE_NOT_FOUND]: Cannot find module 'a'\n    at x\nNode.js v22.22.0"), "Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'a'");
  assert.equal(summarizeStderr("starting\nJiraAuthException: token expired\n    at x"), "JiraAuthException: token expired");
});

test("with no error line the first non-empty line wins, with banner and stack frames ignored", () => {
  assert.equal(summarizeStderr("\n  \nfetch failed: 503\n    at y\nNode.js v22.22.0\n"), "fetch failed: 503");
  assert.equal(summarizeStderr("    at y\nNode.js v22.22.0\n"), "");
});

test("a one-line stderr is the summary and carries no separate detail", async () => {
  const { err, stderr } = await node("console.error('nope'); process.exit(3)");
  assert.deepEqual(commandFailure({ stderr, err }), { error: "nope" });
});

test("an empty stderr with a non-zero exit falls to stdout, then to the exit code", async () => {
  const { err, stderr } = await node("process.exit(7)");
  assert.deepEqual(commandFailure({ stderr, err }), { error: "exited with code 7" });
  assert.deepEqual(commandFailure({ stderr, stdoutTail: "partial row", err }), { error: "partial row" });
});

test("an ENOENT names the missing command", async () => {
  const { err, stderr } = await run(["/nonexistent/engram-provider"]);
  assert.equal(err.code, "ENOENT");
  const f = commandFailure({ stderr, err });
  assert.match(f.error, /ENOENT/);
  assert.match(f.error, /engram-provider/);
  assert.equal(f.detail, undefined);
});

test("a command killed by a signal says so", () => {
  assert.equal(commandFailure({ stderr: "", err: { code: null, signal: "SIGTERM", message: "Command failed: x\n" } }).error, "killed by SIGTERM");
});

test("lines the caller marks as progress are not summarized, and a very long buffer is capped in detail", () => {
  assert.equal(commandFailure({ stderr: "progress 1/2\nboom\nprogress 2/2\n", err: {}, skip: /^progress /}).error, "boom");
  const f = commandFailure({ stderr: `Error: x\n${"y".repeat(50000)}`, err: {} });
  assert.equal(f.error, "Error: x");
  assert.ok(f.detail.length < 33000 && /more characters\)$/.test(f.detail));
});
