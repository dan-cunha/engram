// Both runners read their waiting acts from lib/wait-list.mjs. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, needsUser } from "../hooks/next-autofire.mjs";
import { policyOf } from "../hooks/autofire-patterns.mjs";
import { AUTOFIRE_DEFAULTS } from "../lib/autotorch.mjs";
import { claudeArgs, contractText } from "../lib/chain-supervisor.mjs";
import { IN_PANE_PARK_LISTS, WAITING_ACTS, inPaneWaitingActsText, HEADLESS_DENY_LIST, HEADLESS_NEVER_ASK, PARKED_HEADING, headlessWaitingActsLine, HEADLESS_NO_STASH_LINE } from "../lib/wait-list.mjs";

const ARMED = { count: 0, lastNext: null, handoff: false, armed: true, handoffPrompt: false, run: null, gen: 1, session: null, parked: [], notificationTurn: false, heldTorch: null, heldNoticed: null };

test("the in-pane park lists are the autofire defaults and the policy a bare config gets", () => {
  for (const [key, list] of Object.entries(IN_PANE_PARK_LISTS)) {
    assert.equal(AUTOFIRE_DEFAULTS[key], list, key);
    assert.equal(policyOf({})[key], list, key);
  }
});

test("needsUser parks on the words wait-list.mjs holds", () => {
  for (const [key, word] of [["park_verbs", "push"], ["park_release_verbs", "release"]]) {
    assert.ok(IN_PANE_PARK_LISTS[key].includes(word));
    assert.equal(needsUser(`Next: ${word} the build.`, {}), true);
  }
});

test("the in-pane block reason carries the waiting-acts text from wait-list.mjs", () => {
  const verdict = decide({ message: "Done.\n\nNext: run the migration tests.", env: {}, cfg: { enabled: true, max_chain: 3, pause_cut_tokens: 150_000, torch_requires_arm: true }, state: ARMED, stopHookActive: true, tokens: 1000, canTorch: () => true, pendingAuto: false }).verdict;
  assert.ok(verdict.reason.includes(inPaneWaitingActsText(policyOf({}))));
});

test("claude is launched with exactly wait-list.mjs's headless deny list", () => {
  const args = claudeArgs({ prompt: "/goal P", contract: "C", runDir: "/r/run1", n: 1, cut: 110000, name: "chain-proj-run1-g1", model: "opus", effort: "high" });
  assert.deepEqual(args.slice(args.indexOf("--disallowedTools") + 1, args.indexOf("--settings")), HEADLESS_DENY_LIST);
  for (const pattern of ["Bash(git push *--delete*)", "Bash(git push -d*)", "Bash(git push * -d*)", "Bash(git push * +*)", "Bash(git push * -f*)", "Bash(git push * --force*)"]) {
    assert.ok(HEADLESS_DENY_LIST.includes(pattern), pattern);
  }
});

test("the contract carries the headless waiting-act strings from wait-list.mjs", () => {
  const lines = contractText("/r").split("\n");
  assert.ok(lines.some((l) => l.startsWith(`- ${HEADLESS_NEVER_ASK} `)));
  assert.ok(lines.includes(`- ${headlessWaitingActsLine(PARKED_HEADING)}`));
  assert.ok(lines.includes(HEADLESS_NO_STASH_LINE));
});

test("the in-pane waiting-acts text is unchanged for the default policy", () => {
  assert.equal(
    inPaneWaitingActsText(policyOf({})),
    "If this Next needs the user (a push, opening/merging/closing a PR or MR, a merge on the remote, a deploy, publishing a release, sending or posting to an external service or person, a deletion outside the repo or worktree, " +
      "a physical or credential step only they can do, or a choice in their domain: taste, scope expansion, money, someone else's work, or their requirements conflicting), do not run it. ",
  );
});

test("the in-pane waiting-acts text is unchanged for a custom name and pronouns", () => {
  assert.equal(
    inPaneWaitingActsText(policyOf({ user_name: "Sam", user_subject_pronoun: "she", user_possessive_pronoun: "her" })),
    "If this Next needs Sam (a push, opening/merging/closing a PR or MR, a merge on the remote, a deploy, publishing a release, sending or posting to an external service or person, a deletion outside the repo or worktree, " +
      "a physical or credential step only she can do, or a choice in her domain: taste, scope expansion, money, someone else's work, or her requirements conflicting), do not run it. ",
  );
});

test("both runners read WAITING_ACTS", () => {
  const inPane = inPaneWaitingActsText(policyOf({}));
  const contract = contractText("/r");
  for (const act of WAITING_ACTS) {
    assert.ok(inPane.includes(act), `in-pane: ${act}`);
    assert.ok(contract.includes(act), `headless: ${act}`);
  }
  assert.ok(inPane.includes(WAITING_ACTS.join(", ")));
  assert.ok(contract.includes(WAITING_ACTS.join(", ")));
});

test("the headless contract names the feature-branch exception and the real parked heading", () => {
  const contract = contractText("/r");
  assert.ok(contract.includes("The one exception: push new commits to the thread's own feature branch; that push is allowed even though it sends to a remote. Never push to main, master, or development, never force-push, and never delete a remote branch."));
  assert.ok(contract.includes(`park it under the open-questions heading \`${PARKED_HEADING}\` and keep working`));
});

test("the headless contract no longer carries the old push rule", () => {
  assert.ok(!contractText("/r").includes("Push only the thread's own feature branch"));
  assert.ok(!contractText("/r").includes("never open a PR"));
});
