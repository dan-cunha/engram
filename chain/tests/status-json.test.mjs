import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { world, done, startRun, result, say, BIN } from "./chain-helpers.mjs";

const run = (bin, w, args) => spawnSync(bin, args, { cwd: w.proj, env: process.env, encoding: "utf8" });

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const shape = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, typeOf(v)]));

const SUMMARY_SHAPE = {
  slug: "string", run: "string", dir: "string", goal: "string", name: "null", heading: "string", check: "string",
  cwd: "string", worktree: "null", started: "string", active: "string", state: "string", result: "null",
  generations: "number", latestGen: "number", cost: "number", closed: "null", marks: "object",
  driverPid: "null", driverAlive: "boolean", childPid: "null", childAlive: "boolean",
  cut: "number", model: "string", effort: "string",
};

const LIVE_SHAPE = {
  n: "number", attempt: "number", sessionId: "null", name: "string", pid: "null", alive: "boolean",
  contextTokens: "null", cut: "number", turns: "number", startedAt: "null", elapsedMs: "null", wallClockMs: "number",
  retries: "number", lastSaid: "array", currentTool: "null", rateLimited: "boolean", cost: "number", tokens: "object",
};

const GENERATION_SHAPE = {
  n: "number", state: "string", attempts: "array", sessionId: "null", durationMs: "number", cost: "number",
  contextTokens: "null", from: "null", torch: "null", driverLines: "array", messages: "array",
};
const OPENER_GENERATION_SHAPE = { ...GENERATION_SHAPE, torch: "object" };
const FOLLOWING_GENERATION_SHAPE = { ...GENERATION_SHAPE, from: "number" };

function seeded() {
  const w = world();
  const runDir = startRun(w, { check: "true" });
  writeFileSync(join(runDir, "gen-1.jsonl"), [say("working"), result(1.25)].map((e) => JSON.stringify(e)).join("\n") + "\n");
  return { w, runDir };
}

test("status --json <run>: summary, live and generations carry the dashboard's fields and types", () => {
  const { w, runDir } = seeded();
  const out = run(BIN, w, ["status", "--json", runDir]);
  assert.equal(out.status, 0);
  assert.equal(out.stderr, "");
  const body = JSON.parse(out.stdout);
  assert.deepEqual(Object.keys(body), ["summary", "limits", "live", "generations"]);
  assert.deepEqual(shape(body.summary), SUMMARY_SHAPE);
  assert.deepEqual(shape(body.live), LIVE_SHAPE);
  assert.deepEqual(body.limits, { gen_wall_clock_hours: 3, max_gens: 10 });
  assert.deepEqual(body.generations.map(shape), [OPENER_GENERATION_SHAPE, FOLLOWING_GENERATION_SHAPE]);
  assert.equal(body.summary.dir, runDir);
  assert.equal(body.summary.check, "true");
  assert.equal(body.summary.cost, 1.25);
  assert.equal(body.live.n, 1);
  assert.deepEqual(body.live.lastSaid, ["working"]);
  done(w);
});

test("status --json <run>: live is null before any generation log, and a run name resolves like the text form", () => {
  const w = world();
  const runDir = startRun(w);
  const body = JSON.parse(run(BIN, w, ["status", "--json", runDir.split("/").at(-1)]).stdout);
  assert.equal(body.live, null);
  assert.equal(body.summary.dir, runDir);
  assert.equal(body.summary.latestGen, null);
  done(w);
});

test("status --json: a live driver shows its pid", () => {
  const { w, runDir } = seeded();
  writeFileSync(join(runDir, "driver.pid"), `${process.pid}\n`);
  const { summary } = JSON.parse(run(BIN, w, ["status", "--json", runDir]).stdout);
  assert.equal(summary.driverPid, process.pid);
  assert.equal(summary.driverAlive, true);
  done(w);
});

test("status --json with no run lists every run of the repo as {runs:[summary]}", () => {
  const { w, runDir } = seeded();
  const out = run(BIN, w, ["status", "--json"]);
  assert.equal(out.status, 0);
  assert.equal(out.stderr, "");
  const body = JSON.parse(out.stdout);
  assert.deepEqual(Object.keys(body), ["runs"]);
  assert.equal(body.runs.length, 1);
  assert.deepEqual(shape(body.runs[0]), SUMMARY_SHAPE);
  assert.equal(body.runs[0].dir, runDir);
  done(w);
});

test("status --json: limits carry max_gens and a run's own wall-clock budget", () => {
  const w = world();
  const runDir = startRun(w, { budgets: { gen_wall_clock_hours: 1, max_gens: 4 } });
  assert.deepEqual(JSON.parse(run(BIN, w, ["status", "--json", runDir]).stdout).limits, { gen_wall_clock_hours: 1, max_gens: 4 });
  done(w);
});

test("status --json: limits show the cap the driver will apply, including one it will add to a run with no recorded cap, and the cost budget when set", () => {
  const w = world();
  const runDir = startRun(w, { budgets: { max_cost_usd: 7.5 } });
  const recorded = JSON.parse(run(BIN, w, ["status", "--json", runDir]).stdout).limits;
  assert.deepEqual(recorded, { gen_wall_clock_hours: 3, max_gens: 10, max_cost_usd: 7.5 });
  const legacy = startRun(w, { budgets: { max_gens: null } });
  writeFileSync(join(legacy, "gen-4.torch.md"), "# g\n\n## Next   go\n");
  assert.equal(JSON.parse(run(BIN, w, ["status", "--json", legacy]).stdout).limits.max_gens, 14);
  assert.match(run(BIN, w, ["status", legacy]).stdout, /generations capped at 14/);
  done(w);
});

test("status --json list skips an unreadable run and keeps the readable ones", () => {
  const { w, runDir } = seeded();
  const broken = join(dirname(runDir), "99999999-000000");
  mkdirSync(broken);
  writeFileSync(join(broken, "run.json"), "null");
  const out = run(BIN, w, ["status", "--json"]);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout).runs.map((r) => r.dir), [runDir]);
  done(w);
});

test("status --json=value is a usage error with nothing on stdout", () => {
  const { w } = seeded();
  for (const flag of ["--json=true", "--json=x"]) {
    const out = run(BIN, w, ["status", flag]);
    assert.equal(out.status, 1);
    assert.equal(out.stdout, "");
    assert.match(out.stderr, /chain: --json takes no value/);
  }
  done(w);
});

test("status --json with no runs prints an empty list", () => {
  const w = world();
  const out = run(BIN, w, ["status", "--json"]);
  assert.equal(out.status, 0);
  assert.deepEqual(JSON.parse(out.stdout), { runs: [] });
  done(w);
});

test("status --json <unknown>: nothing on stdout, the error on stderr, exit 1", () => {
  const { w } = seeded();
  const out = run(BIN, w, ["status", "--json", "no-such-run"]);
  assert.equal(out.status, 1);
  assert.equal(out.stdout, "");
  assert.match(out.stderr, /chain: no chain run "no-such-run"/);
  done(w);
});

test("status without --json is unchanged", () => {
  const { w, runDir } = seeded();
  const out = run(BIN, w, ["status", runDir]).stdout;
  assert.match(out, /^run {9}/);
  assert.match(out, /cost {8}\$1\.25/);
  done(w);
});
