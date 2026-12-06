// engram chain tests — the closed state. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { runChain, closeRun, answerBlocked, inspectGeneration } from "../lib/chain-supervisor.mjs";
import { closedReason, openQuestion } from "../lib/chain-torch.mjs";
import { runState, runSummary, generationState } from "../lib/chain-runs.mjs";
import { readClosed } from "../lib/run-layout.mjs";
import { world, done, startRun, result, heredoc, call, calls, harness, chain } from "./chain-helpers.mjs";

const settled = (runDir) => writeFileSync(join(runDir, "driver.log"), "");
const BLOCKED_TORCH = "# g\n\n## Next   BLOCKED: which repo?\n## Where  /proj";

test("a CLOSED: Next line ends the run at once and writes the CLOSED marker with the line's text", async () => {
  const w = world();
  const runDir = startRun(w);
  call(w, 1, { sh: heredoc(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   CLOSED: not the team's repo, false match\n## Where  /proj"), out: [result(0.1)] });
  const h = harness();
  assert.deepEqual(await runChain(runDir, { ...h.opts, cut: 5000 }), { outcome: "closed", generations: 1 });
  assert.equal(calls(w), 1);
  const marker = JSON.parse(readFileSync(join(runDir, "CLOSED"), "utf8"));
  assert.equal(marker.reason, "not the team's repo, false match");
  assert.equal(marker.by, "generation");
  assert.ok(Number.isFinite(Date.parse(marker.ts)));
  assert.equal(runState(runDir), "closed");
  assert.equal(generationState(runDir, 1, { latest: 1, childAlive: false }), "closed");
  assert.ok(h.tells.some((m) => /closed at generation 1/.test(m)));
  assert.match(h.logs.at(-1), /generation 1 CLOSED: not the team's repo/);
  done(w);
});

test("runState is closed, not blocked, for a run with a CLOSED marker and an open BLOCKED torch", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH);
  assert.equal(runState(runDir), "blocked");
  writeFileSync(join(runDir, "CLOSED"), JSON.stringify({ reason: "void", ts: "2026-11-27T00:00:00.000Z", by: "user" }));
  assert.equal(runState(runDir), "closed");
  assert.equal(generationState(runDir, 1, { latest: 1, childAlive: false }), "closed");
  writeFileSync(join(runDir, "DONE"), "");
  assert.equal(runState(runDir), "closed");
  done(w);
});

test("a live driver outranks CLOSED, and a torn CLOSED file still reads closed", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "CLOSED"), "{not json");
  assert.equal(runState(runDir), "closed");
  assert.deepEqual(readClosed(runDir), { reason: null, ts: null, by: "user" });
  writeFileSync(join(runDir, "driver.pid"), `${process.pid}\n`);
  assert.equal(runState(runDir), "live");
  done(w);
});

test("engram chain close refuses a live run and writes a user marker otherwise", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "driver.pid"), `${process.pid}\n`);
  assert.throws(() => closeRun(runDir, "void"), /live run.*stop/);
  assert.throws(() => chain(w, ["close", runDir, "--reason", "void"]), /cannot close a live run/);
  assert.equal(existsSync(join(runDir, "CLOSED")), false);
  writeFileSync(join(runDir, "driver.pid"), "999999\n");
  settled(runDir);
  assert.throws(() => chain(w, ["close", runDir]), /--reason/);
  assert.match(chain(w, ["close", runDir, "--reason", "false match"]), /CLOSED written/);
  const marker = readClosed(runDir);
  assert.equal(marker.reason, "false match");
  assert.equal(marker.by, "user");
  assert.match(chain(w, ["status", runDir]), /closed {6}by user at .*: false match/);
  done(w);
});

test("a closed run refuses to start until CLOSED is removed", async () => {
  const w = world();
  const runDir = startRun(w);
  settled(runDir);
  closeRun(runDir, "void");
  const h = harness();
  const r = await runChain(runDir, { ...h.opts, cut: 5000 });
  assert.equal(r.outcome, "refused");
  assert.match(r.reason, /CLOSED exists/);
  done(w);
});

test("a closed run refuses an answer before writing anything, and has no open question", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH);
  settled(runDir);
  closeRun(runDir, "void");
  assert.equal(openQuestion(runDir), null);
  assert.throws(() => answerBlocked(runDir, "main"), /closed/);
  assert.equal(readFileSync(join(runDir, "gen-1.torch.md"), "utf8"), BLOCKED_TORCH);
  assert.equal(existsSync(join(runDir, "ANSWER")), false);
  assert.throws(() => chain(w, ["answer", "main"]), /closed/);
  done(w);
});

test("CLOSED outranks DONE and STOP everywhere, and chain close refuses a DONE or CLEARED run", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.torch.md"), "# g\n\n## Next   CLOSED: void\n");
  writeFileSync(join(runDir, "DONE"), "");
  writeFileSync(join(runDir, "STOP"), "");
  assert.equal(inspectGeneration(runDir, 1, 3000).kind, "closed");
  writeFileSync(join(runDir, "CLOSED"), JSON.stringify({ reason: "void", ts: "2026-11-27T00:00:00.000Z", by: "generation" }));
  assert.equal(runState(runDir), "closed");
  assert.equal(generationState(runDir, 1, { latest: 1, childAlive: false }), "closed");
  const doneRun = startRun(w);
  settled(doneRun);
  writeFileSync(join(doneRun, "DONE"), "");
  assert.throws(() => closeRun(doneRun, "void"), /DONE/);
  const clearedRun = startRun(w);
  settled(clearedRun);
  writeFileSync(join(clearedRun, "CLEARED"), "");
  assert.throws(() => closeRun(clearedRun, "void"), /CLEARED/);
  assert.equal(existsSync(join(doneRun, "CLOSED")) || existsSync(join(clearedRun, "CLOSED")), false);
  done(w);
});

test("a bare CLOSED: Next takes its reason from the next line, and a reasonless close reads as no reason", () => {
  assert.equal(closedReason("# g\n\n## Next\nCLOSED: not our repo\n"), "not our repo");
  assert.equal(closedReason("# g\n\n## Next   CLOSED:\nnot our repo, false match\n## Where  /p"), "not our repo, false match");
  assert.equal(closedReason("# g\n\n## Next\nCLOSED:\nnot our repo\n"), "not our repo");
  assert.equal(closedReason("# g\n\n## Next   CLOSED:\n## Where  /p"), "");
  assert.equal(closedReason("# g\n\n## Next   keep going\n"), null);
  const w = world();
  const runDir = startRun(w);
  settled(runDir);
  writeFileSync(join(runDir, "CLOSED"), JSON.stringify({ reason: "", ts: "2026-11-27T00:00:00.000Z", by: "generation" }));
  assert.match(chain(w, ["status", runDir]), /closed {6}by generation at .*: \(no reason\)/);
  done(w);
});
