import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeRun } from "../../chain/lib/chain-supervisor.mjs";
import { runSummary } from "../../chain/lib/chain-runs.mjs";
import { teamRunSummary, teamRunDetail } from "../lib/project.mjs";
import { world, done, startRun } from "../../chain/tests/chain-helpers.mjs";

const settled = (runDir) => writeFileSync(join(runDir, "driver.log"), "");
const BLOCKED_TORCH = "# g\n\n## Next   BLOCKED: which repo?\n## Where  /proj";

test("the team summary and run detail carry the closed state and its reason", () => {
  const w = world();
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.torch.md"), BLOCKED_TORCH);
  settled(runDir);
  closeRun(runDir, "photostudio-api is not the team's repo");
  const summary = runSummary(runDir);
  assert.equal(summary.state, "closed");
  assert.equal(summary.closed.by, "user");
  const team = teamRunSummary(summary);
  assert.equal(team.state, "closed");
  assert.equal(team.closedReason, "photostudio-api is not the team's repo");
  const detail = teamRunDetail(runDir);
  assert.equal(detail.summary.state, "closed");
  assert.equal(detail.summary.closedReason, "photostudio-api is not the team's repo");
  assert.equal(detail.blocked, null);
  assert.equal(teamRunSummary({ ...summary, state: "blocked", closed: null }).closedReason, null);
  done(w);
});
