// engram chain tests — exclusive processes, wall-clock, STOP, orphans, notify. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { notify as pluginNotify } from "../lib/terminal.mjs";
import { notify as chainNotify } from "../lib/chain-notify.mjs";
import { runChain } from "../lib/chain-supervisor.mjs";
import { FAKE_LOGGER, executable, world, done, startRun, call, calls, harness } from "./chain-helpers.mjs";

test("leftover exclusive-process pids between generations are logged, never refused or killed", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { retries_per_gen: 1, exclusive_processes: ["sim-a"] } });
  call(w, 1, { sh: `echo sim-a > '${join(w.fake, "pgrep-hit")}'` });
  call(w, 2, { sh: `touch '${join(runDir, "DONE")}'` });
  const h = harness();
  assert.equal((await runChain(runDir, h.opts)).outcome, "done");
  assert.ok(h.logs.some((l) => /leftover exclusive processes \(left alone\): sim-a:4242/.test(l)));
  done(w);
});

test("the wall-clock cap SIGTERMs the generation and takes the retry path", async () => {
  const w = world();
  const runDir = startRun(w, { budgets: { gen_wall_clock_hours: 0.0001, retries_per_gen: 0 } });
  call(w, 1, { sh: "exec sleep 30" });
  const started = Date.now();
  const h = harness();
  assert.equal((await runChain(runDir, h.opts)).outcome, "gave-up");
  assert.ok(Date.now() - started < 10_000);
  assert.ok(h.logs.some((l) => /killed at the wall-clock cap/.test(l)));
  assert.equal(existsSync(join(runDir, "child.pid")), false);
  done(w);
});

test("STOP written mid-generation SIGTERMs the live child and ends the loop", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: "exec sleep 30" });
  setTimeout(() => writeFileSync(join(runDir, "STOP"), ""), 700);
  const started = Date.now();
  const h = harness();
  assert.equal((await runChain(runDir, h.opts)).outcome, "stopped");
  assert.ok(Date.now() - started < 10_000);
  assert.equal(calls(w), 1);
  assert.ok(h.logs.includes("STOP present; exiting"));
  done(w);
});

test("a generation left running by a dead driver is terminated before the loop resumes", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: "sleep 60" });
  const orphan = spawn(join(w.bin, "claude"), [], { env: process.env, stdio: "ignore", detached: true });
  orphan.unref();
  await new Promise((r) => setTimeout(r, 300));
  writeFileSync(join(runDir, "child.pid"), `${orphan.pid}\n`);
  call(w, 2, { sh: `touch '${join(runDir, "DONE")}'` });
  const h = harness();
  assert.equal((await runChain(runDir, { ...h.opts, sleep: () => new Promise((r) => setTimeout(r, 100)) })).outcome, "done");
  assert.ok(h.logs.some((l) => new RegExp(`pid ${orphan.pid} .* still running`).test(l)));
  assert.throws(() => process.kill(orphan.pid, 0));
  done(w);
});

for (const [owner, notify] of [["plugin", pluginNotify], ["chain", chainNotify]]) test(`${owner} notify prefers wsh notify + badge and falls back to osascript when wsh is missing or fails`, () => {
  const w = world();
  executable(join(w.bin, "wsh"), FAKE_LOGGER("wsh"));
  notify('chain "done"');
  assert.equal(readFileSync(join(w.fake, "wsh.log"), "utf8"), 'notify chain "done"\nbadge\n');
  assert.equal(existsSync(join(w.fake, "osascript.log")), false);

  writeFileSync(join(w.fake, "wsh-fail"), "");
  notify("second");
  assert.match(readFileSync(join(w.fake, "osascript.log"), "utf8"), /display notification "second" with title "chain"/);

  rmSync(join(w.bin, "wsh"));
  notify("third");
  assert.match(readFileSync(join(w.fake, "osascript.log"), "utf8"), /"third"/);
  done(w);
});

for (const [owner, moduleFile] of [["plugin", "terminal.mjs"], ["chain", "chain-notify.mjs"]]) test(`${owner} notify returns silently and exits cleanly when wsh is not executable and osascript is absent`, () => {
  const w = world();
  const callNotify = () => spawnSync(process.execPath, ["--input-type=module", "-e", `const { notify } = await import(${JSON.stringify(new URL(`../lib/${moduleFile}`, import.meta.url).href)}); notify("nobody home"); console.log("returned");`], { env: { ...process.env, PATH: w.bin }, encoding: "utf8", timeout: 15000 });
  writeFileSync(join(w.bin, "wsh"), FAKE_LOGGER("wsh"), { mode: 0o644 });
  rmSync(join(w.bin, "osascript"));

  const silent = callNotify();
  assert.equal(silent.status, 0);
  assert.equal(silent.stdout, "returned\n");
  assert.equal(silent.stderr, "");

  executable(join(w.bin, "osascript"), FAKE_LOGGER("osascript"));
  assert.equal(callNotify().status, 0);
  assert.match(readFileSync(join(w.fake, "osascript.log"), "utf8"), /"nobody home"/);
  assert.equal(existsSync(join(w.fake, "wsh.log")), false);
  done(w);
});
