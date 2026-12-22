// next-autofire Stop hook: pure decisions, plus real runs against a fake `wsh` and a temp config dir. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, realpathSync, chmodSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { asksUserToCheck, decide, findNext, needsUser, noToolCallsSinceBlock, noToolCallsSinceBlockOfFile, once, parkedStepsAbove, stopReads } from "../hooks/next-autofire.mjs";
import { readState, writeState, statePath, claimHandoff } from "../lib/autotorch-state.mjs";
import { armedContext } from "../lib/autofire-vocabulary.mjs";
import { endArmedRun } from "../lib/autotorch.mjs";
import { policyOf } from "../hooks/autofire-patterns.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "next-autofire.mjs");
const TORCH_BIN = join(ROOT, "..", "torch", "bin", "torch");
const ARM_HOOK = join(ROOT, "hooks", "auto-torch-arm.mjs");
const LOADER = join(ROOT, "loader", "loader.mjs");

const SAM = { user_name: "Sam", user_subject_pronoun: "she", user_possessive_pronoun: "her" };
const CFG = { enabled: true, max_chain: 3, pause_cut_tokens: 150_000, torch_requires_arm: true, ...SAM };
const FRESH = { count: 0, lastNext: null, handoff: false, armed: false, handoffPrompt: false, run: null, gen: 1, session: null, parked: [], notificationTurn: false, heldTorch: null, heldNoticed: null, waveCheckFailed: false, pended: null, policySession: null, paused: false, pausedOn: null };
const ARMED = { ...FRESH, armed: true, policySession: "s1" };
const NONE = { verdict: null, state: null, end: null };
const STOOD_DOWN = { ...NONE, skipped: true };
const HOLD_LINE = `auto-torch: holding "Next 🔦 (migrate): run the migration tests.": could not read the session transcript to check background tasks.`;
const WAVE_SKIP = { ...NONE, skip: "wave-check-failed" };
const PLAIN = "Done.\n\nNext: run the migration tests.";
const TORCH = "Done.\n\nNext 🔦 (migrate): run the migration tests.";

const run = (over = {}) => decide({
  message: PLAIN, env: {}, cfg: CFG, state: ARMED, stopHookActive: true, tokens: 1000, sessionId: "s1", canTorch: () => true, pendingAuto: false, ...over,
});

test("findNext reads torch, plain, and bold lines, and takes the last one", () => {
  assert.deepEqual(findNext(TORCH), { text: "Next 🔦 (migrate): run the migration tests.", torch: true });
  assert.deepEqual(findNext(PLAIN), { text: "Next: run the migration tests.", torch: false });
  assert.equal(findNext("**Next:** run it").torch, false);
  assert.equal(findNext("**Next 🔦 label:** run it").torch, true);
  assert.equal(findNext("  Next: a\nmore\nNext 🔦 b: c\ntail").text, "Next 🔦 b: c");
  assert.equal(findNext("The Next: step is nothing"), null);
  assert.equal(findNext("Nextly: no"), null);
  assert.equal(findNext(undefined), null);
});

test("findNext reads `Next (torch):`, plain and bold, as a torch line, and no other parenthesized label", () => {
  assert.deepEqual(findNext("Done.\n\nNext (torch): migrate the store."), { text: "Next (torch): migrate the store.", torch: true });
  assert.deepEqual(findNext("**Next (torch):** migrate the store."), { text: "**Next (torch):** migrate the store.", torch: true });
  assert.equal(findNext("**Next (torch)**: migrate the store.").torch, true);
  assert.equal(findNext("Next (inline): migrate the store."), null);
  assert.equal(findNext("Next (torchy): migrate the store."), null);
});

test("a `Next (torch):` line blocks with a torch reason at any context size", () => {
  const { verdict, state } = run({ message: "Done.\n\nNext (torch): migrate the store.", tokens: 10, state: ARMED });
  assert.match(verdict.reason, /torch:torch/);
  assert.equal(state.handoff, true);
});

test("findNext ignores Next lines inside fenced code blocks", () => {
  assert.equal(findNext("Done.\n```\nNext: inside a fence\n```"), null);
  assert.equal(findNext("~~~md\nNext: inside a tilde fence\n~~~"), null);
  assert.equal(findNext("Next: real\n```\nNext: fenced\n```").text, "Next: real");
  assert.equal(findNext("```\ncode\n```\nNext: after the fence").text, "Next: after the fence");
});

test("findNext does not fire when the Next or text after it asks Sam a question", () => {
  assert.equal(findNext("Next: should I run the migration tests?"), null);
  assert.equal(findNext("**Next:** run the tests, ok?**"), null);
  assert.equal(findNext("Next: run the tests.\n\nWant me to also lint?"), null);
  assert.equal(findNext("Next: run the tests.\nDetail one.\nAny objection?\nDetail two."), null);
  assert.equal(findNext("Next: run the tests.\n```\nwhy?\n```").text, "Next: run the tests.");
  assert.equal(findNext("Next: run the tests.\n\nOverflow block: a note.\nSecond line.\n\n").text, "Next: run the tests.");
});

const SAM_ARMED_CONTEXT = armedContext(policyOf(CFG));

test("the park policy is stated once, in the armed context: outward acts, physical or credential steps, Sam's own choices, and how to close a park", () => {
  assert.match(SAM_ARMED_CONTEXT, /If this Next needs Sam \(a push, opening\/merging\/closing a PR or MR, a merge on the remote, a deploy, publishing a release, sending or posting to an external service or person, a deletion outside the repo or worktree, a physical or credential step only she can do, or a choice in her domain: taste, scope expansion, money, someone else's work, or her requirements conflicting\), do not run it\./);
  assert.match(SAM_ARMED_CONTEXT, /Park that Next\. Finish every other in-scope step that is unblocked and does not need Sam, skipping steps that depend on that Next\./);
  assert.match(SAM_ARMED_CONTEXT, /make your last line the parked step as a plain `Next:` line, even if you parked other steps earlier, and list those other parked steps above it, one per line/);
  assert.match(SAM_ARMED_CONTEXT, /If nothing else is unblocked, reply with only that same step as a plain `Next:` line, word for word; never end the turn with no output\./);
});

test("each fire's reason points at the armed policy instead of repeating it, and stays short", () => {
  const reasons = [
    run({ message: TORCH, state: ARMED }).verdict.reason,
    run().verdict.reason,
    run({ message: "Pushed.\n\nNext: push main to GitLab.", state: ARMED }).verdict.reason,
  ];
  for (const reason of reasons) {
    assert.match(reason, /auto-fire park policy/);
    assert.doesNotMatch(reason, /a physical or credential step|Local work is not parked|word for word|one per line/);
    assert.ok(reason.split("\n")[0].length <= 150, reason);
  }
});

const MODEL_PARKED = "Next: confirm the retention window with Sam.";

test("a Next the model parks itself (not a PARK_NEXT match) is recorded parked when closed again, and ends the run as parked", () => {
  assert.equal(needsUser(MODEL_PARKED), false);
  const first = run({ message: `Done.\n\n${MODEL_PARKED}`, state: ARMED });
  assert.equal(first.verdict.decision, "block");
  assert.equal(first.state.lastNext, MODEL_PARKED);
  const second = run({ message: `Ran the unblocked steps.\n\n${MODEL_PARKED}`, state: first.state });
  assert.equal(second.verdict, null);
  assert.equal(second.end, "parked");
  assert.deepEqual(second.state.parked, []);
  assert.deepEqual(second.endState.parked.map((p) => p.text), [MODEL_PARKED]);
});

test("the block reason has the model close a park with the same plain Next, and that close is recorded parked and ends the run", () => {
  for (const given of [MODEL_PARKED, "Next 🔦 (retention): confirm the retention window with Sam."]) {
    const first = run({ message: `Done.\n\n${given}`, state: { ...ARMED, run: "/r", gen: 2 } });
    assert.match(first.verdict.reason, /auto-fire park policy/);
    assert.match(SAM_ARMED_CONTEXT, /reply with only that same step as a plain `Next:` line, word for word; never end the turn with no output/);
    assert.doesNotMatch(SAM_ARMED_CONTEXT, /end the turn now with no further output/);
    const closed = run({ message: MODEL_PARKED, state: first.state });
    assert.deepEqual([closed.verdict, closed.end], [null, "parked"]);
    assert.deepEqual(closed.endState.parked.map((p) => p.text), [MODEL_PARKED]);
    assert.equal(closed.state.run, null);
    assert.deepEqual(closed.state.parked, []);
  }
});

test("a model-judged park closes as parked even when context crossed the pause cut between the inline block and the close", () => {
  const first = run({ message: `Done.\n\n${MODEL_PARKED}`, state: ARMED });
  assert.equal(first.state.handoff, false);
  const closed = run({ message: `Ran the rest.\n\n${MODEL_PARKED}`, state: first.state, tokens: 200_000 });
  assert.deepEqual([closed.verdict, closed.end], [null, "parked"]);
  assert.deepEqual(closed.endState.parked.map((p) => p.text), [MODEL_PARKED]);
});

test("a silent close after an inline or torch block that ran does not end the run or park the Next", () => {
  for (const message of [`Done.\n\n${MODEL_PARKED}`, TORCH]) {
    const first = run({ message, state: { ...ARMED, run: "/r", gen: 2 } });
    for (const silent of ["", undefined]) assert.deepEqual(run({ message: silent, state: first.state }), NONE);
  }
});

test("a silent close is not a park when unarmed, on a notification turn, or after a failed Wave check", () => {
  const first = run({ message: `Done.\n\n${MODEL_PARKED}`, state: ARMED });
  assert.deepEqual(run({ message: "", state: { ...first.state, armed: false } }), NONE);
  assert.deepEqual(run({ message: "", state: { ...first.state, notificationTurn: true }, stopHookActive: false }), NONE);
  const waveFailed = run({ message: "Done.", state: HELD, canTorch: () => false });
  assert.deepEqual(run({ message: "", state: waveFailed.state }), NONE);
});

test("a silent close after an already-recorded park ends the run once, with the park listed once", () => {
  const first = run({ message: "Next: push main.", state: ARMED });
  const silent = run({ message: "", state: first.state });
  assert.equal(silent.end, "parked");
  assert.deepEqual((silent.endState ?? first.state).parked.map((p) => p.text), ["Next: push main."]);
});

test("extra parked steps listed one per line above the final Next: are recorded with it", () => {
  const first = run({ message: `Done.\n\n${MODEL_PARKED}`, state: ARMED });
  const closing = run({ message: `Ran the rest.\n\nNext: other parked step\n**Next:** third parked step.\n${MODEL_PARKED}`, state: first.state });
  assert.equal(closing.end, "parked");
  assert.deepEqual(closing.endState.parked.map((p) => p.text), ["Next: other parked step", "**Next:** third parked step.", MODEL_PARKED]);
});

test("extra parked steps above a Next that is already parked are recorded too, without duplicates", () => {
  const first = run({ message: "Next: push main.", state: ARMED });
  const closing = run({ message: "Parked.\n\nNext: other parked step\nNext: other parked step.\nNext: push main.", state: first.state });
  assert.equal(closing.end, "parked");
  assert.deepEqual(closing.endState.parked.map((p) => p.text), ["Next: push main.", "Next: other parked step"]);
});

test("parked steps above the final Next are read across blank lines and through list prefixes, and stop at prose", () => {
  assert.deepEqual(parkedStepsAbove("Prose.\n\n- Next: a\n\n* Next: b\n**Next:** c\n\nNext: final"), ["Next: a", "Next: b", "**Next:** c"]);
  assert.deepEqual(parkedStepsAbove("Next: early\nProse between.\n\n- Next: a\nNext: final"), ["Next: a"]);
  assert.deepEqual(parkedStepsAbove("Next: only"), []);
  const first = run({ message: `Done.\n\n${MODEL_PARKED}`, state: ARMED });
  const closing = run({ message: `Ran the rest.\n\n- Next: other parked step\n\n${MODEL_PARKED}`, state: first.state });
  assert.deepEqual(closing.endState.parked.map((p) => p.text), ["Next: other parked step", MODEL_PARKED]);
});

test("a Next line separated from the final Next by other text is not a parked step", () => {
  const first = run({ message: `Done.\n\n${MODEL_PARKED}`, state: ARMED });
  const closing = run({ message: `Next: earlier note\n\nSome prose.\n${MODEL_PARKED}`, state: first.state });
  assert.deepEqual(closing.endState.parked.map((p) => p.text), [MODEL_PARKED]);
});

test("an inline-blocked Next re-emitted as a torch Next fires the torch", () => {
  const first = run({ message: PLAIN, state: ARMED });
  assert.equal(first.state.handoff, false);
  const torched = run({ message: "Context is large.\n\nNext 🔦 (migrate): run the migration tests.", state: first.state });
  assert.match(torched.verdict.reason, /torch:torch/);
  assert.deepEqual([torched.state.handoff, torched.state.count, torched.end], [true, 2, null]);
});

test("a torch Next repeated after a torch block is not a park: it does not re-fire, and the run ends with the torch reported as not fired", () => {
  const first = run({ message: TORCH, state: ARMED });
  const again = run({ message: TORCH, state: first.state });
  assert.deepEqual([again.verdict, again.end], [null, "unfired"]);
  assert.deepEqual([again.state.parked, again.state.handoff, again.state.run, again.state.armed], [[], false, null, true]);
  assert.equal(run({ message: TORCH, state: { ...first.state, armed: false }, cfg: { ...CFG, inline_requires_arm: false } }).end, null);
});

test("a torch block closed as a plain Next: does not re-fire and is recorded parked", () => {
  const first = run({ message: TORCH, state: ARMED });
  assert.equal(first.state.handoff, true);
  const second = run({ message: "Ran the rest.\n\nNext: run the migration tests.", state: first.state });
  assert.equal(second.verdict, null);
  assert.equal(second.end, "parked");
  assert.deepEqual(second.endState.parked.map((p) => p.text), ["Next: run the migration tests."]);
});

test("a close differing only by a trailing period or bold markup does not re-fire", () => {
  const first = run({ message: "Done.\n\nNext: run the migration tests", state: ARMED });
  for (const message of ["Next: run the migration tests.", "**Next:** run the migration tests", "**Next:** run the migration tests.", "Next: **run the migration tests.**", "Next:   Run the  migration tests"]) {
    const again = run({ message, state: first.state });
    assert.deepEqual([again.verdict, again.end], [null, "parked"], message);
  }
});

test("a repeated Next is not recorded parked when the pane is unarmed", () => {
  const first = run({ state: { ...ARMED, armed: false }, cfg: { ...CFG, inline_requires_arm: false } });
  assert.equal(first.verdict.decision, "block");
  const again = run({ state: first.state, cfg: { ...CFG, inline_requires_arm: false } });
  assert.deepEqual([again.verdict, again.state, again.end], [null, null, null]);
});

test("a torch block sets the handoff marker; an inline block does not", () => {
  assert.equal(run({ message: TORCH, state: ARMED }).state.handoff, true);
  assert.equal(run().state.handoff, false);
});

test("a human turn (no stop_hook_active) resets count and dedupe; the post-handoff session keeps the count", () => {
  const spent = { ...ARMED, count: 3, lastNext: PLAIN.split("\n\n")[1] };
  const human = run({ state: spent, stopHookActive: false });
  assert.equal(human.verdict.decision, "block");
  assert.equal(human.state.count, 1);

  const afterHandoff = { ...ARMED, count: 2, lastNext: "Next: old", handoff: true };
  const goSession = run({ state: afterHandoff, stopHookActive: false });
  assert.equal(goSession.verdict.decision, "block");
  assert.deepEqual(goSession.state, { ...ARMED, count: 3, lastNext: PLAIN.split("\n\n")[1] });
  assert.equal(run({ state: { ...afterHandoff, count: 3 }, stopHookActive: false }).verdict, null);
});

test("a human turn that does not block still persists the reset", () => {
  const { verdict, state } = run({ state: { ...FRESH, count: 3, lastNext: "Next: old" }, stopHookActive: false, tokens: 200_000, canTorch: () => false });
  assert.equal(verdict, null);
  assert.deepEqual(state, FRESH);
});

test("case 1: Next 🔦 line blocks with a torch reason at any context size", () => {
  const { verdict, state } = run({ message: TORCH, tokens: 10, state: ARMED });
  assert.equal(verdict.decision, "block");
  assert.match(verdict.reason, /torch:torch/);
  assert.match(verdict.reason, /Next 🔦 \(migrate\)/);
  assert.deepEqual(state, { ...ARMED, count: 1, lastNext: "Next 🔦 (migrate): run the migration tests.", handoff: true });
});

test("case 2: plain Next at or above the pause cut blocks with a torch reason", () => {
  const { verdict } = run({ tokens: 150_000, state: ARMED });
  assert.match(verdict.reason, /torch:torch/);
});

test("case 3: plain Next below the cut runs inline, no torch, even outside Wave", () => {
  const { verdict, state } = run({ tokens: 149_999, canTorch: () => false });
  assert.match(verdict.reason, /inline/);
  assert.doesNotMatch(verdict.reason, /torch:torch/);
  assert.equal(state.count, 1);
});

const POLICY_OPENING = /^The auto-fire park policy applies to every Next auto-fire request in this session/m;

test("a session that was never given the park policy gets it once in the fire's reason, then only the pointer", () => {
  const stranger = { ...ARMED, policySession: null };
  const first = run({ state: stranger });
  assert.match(first.verdict.reason, POLICY_OPENING);
  assert.ok(first.verdict.reason.includes(armedContext(policyOf(CFG)).slice(armedContext(policyOf(CFG)).indexOf("Judge the"), armedContext(policyOf(CFG)).indexOf(" The arm carries"))));
  assert.equal(first.state.policySession, "s1");
  const second = run({ state: first.state, message: "Done.\n\nNext: run the follow-up tests." });
  assert.doesNotMatch(second.verdict.reason, POLICY_OPENING);
  assert.match(second.verdict.reason, /auto-fire park policy/);
});

test("the policy follows the session id: another session's record, an unarmed pane and a park fire all deliver it in full", () => {
  const other = { ...ARMED, policySession: "earlier-session" };
  assert.match(run({ state: other }).verdict.reason, POLICY_OPENING);
  assert.match(run({ state: other, message: TORCH }).verdict.reason, POLICY_OPENING);
  assert.match(run({ state: other, message: "Done.\n\nNext: push main to GitLab." }).verdict.reason, /Park that Next\./);
  const unarmed = run({ cfg: { ...CFG, inline_requires_arm: false }, state: FRESH, stopHookActive: false });
  assert.match(unarmed.verdict.reason, /Local work is not a reason to park/);
  assert.equal(unarmed.state.policySession, "s1");
});

test("a Stop with no session id cannot record the delivery, so every fire carries the policy", () => {
  const first = run({ sessionId: undefined });
  assert.match(first.verdict.reason, POLICY_OPENING);
  assert.match(run({ sessionId: undefined, state: first.state, message: "Done.\n\nNext: run the follow-up tests." }).verdict.reason, POLICY_OPENING);
});

test("a human turn keeps the record of which session holds the policy", () => {
  assert.equal(run({ state: ARMED, stopHookActive: false, message: "Done." }).state.policySession, "s1");
});

test("inline and torch block reasons name the configured user only as the one who can make a Next park", () => {
  const cfg = { ...CFG, user_name: "Alex" };
  const parkClause = /unless the auto-fire park policy says it needs Alex\./;
  assert.match(run({ cfg, tokens: 149_999 }).verdict.reason, parkClause);
  assert.match(run({ cfg, message: TORCH, state: ARMED }).verdict.reason, parkClause);
});

test("omitted, undefined and null tokens count as below the cut", () => {
  assert.match(decide({ message: PLAIN, env: {}, cfg: CFG, state: ARMED, stopHookActive: true, canTorch: () => true, pendingAuto: false }).verdict.reason, /inline/);
  assert.match(run({ tokens: undefined }).verdict.reason, /inline/);
  assert.match(run({ tokens: null }).verdict.reason, /inline/);
});

test("an unreadable transcript counts as past the cut: a plain Next torches in Wave and does not block outside it", () => {
  assert.match(run({ tokensUnreadable: true }).verdict.reason, /torch:torch/);
  assert.deepEqual(run({ tokensUnreadable: true, canTorch: () => false }), WAVE_SKIP);
});

test("an unreadable transcript holds an armed plain Next while tasks are known to be open", () => {
  const held = run({ tokensUnreadable: true, tasksOpen: () => true, openTaskIds: () => ["aaa"] });
  assert.equal(held.verdict, null);
  assert.equal(held.state.heldTorch, PLAIN_TEXT);
});

test("an unreadable transcript that also hides the open tasks does not hold a plain Next: it torches", () => {
  const out = run({ tokensUnreadable: true, tasksOpen: () => true, openTaskIds: () => null });
  assert.match(out.verdict.reason, /torch:torch/);
  assert.equal(out.state.heldTorch, null);
});

test("a torch Next on an unreadable transcript is still held", () => {
  const held = run({ message: TORCH, tokensUnreadable: true, tasksOpen: () => true, openTaskIds: () => null });
  assert.equal(held.verdict, null);
  assert.equal(held.state.heldTorch, "Next 🔦 (migrate): run the migration tests.");
});

test("no Next line allows the stop and resets the count and last Next", () => {
  const { verdict, state } = run({ message: "All done, nothing left.", state: { ...FRESH, count: 2, lastNext: "Next: x" } });
  assert.equal(verdict, null);
  assert.deepEqual(state, FRESH);
});

test("the same Next is never blocked on twice", () => {
  const first = run();
  const second = run({ state: first.state });
  assert.equal(second.verdict, null);
  assert.ok(run({ state: first.state, message: "Next: something else" }).verdict);
});

test("max_chain stops blocking once the count reaches it", () => {
  assert.ok(run({ state: { ...ARMED, count: 2, lastNext: "Next: old" } }).verdict);
  assert.equal(run({ state: { ...ARMED, count: 3, lastNext: "Next: old" } }).verdict, null);
});

test("off switches: env ENGRAM_AUTOFIRE=0 and config enabled=false", () => {
  assert.deepEqual(run({ env: { ENGRAM_AUTOFIRE: "0" } }), STOOD_DOWN);
  assert.deepEqual(run({ cfg: { ...CFG, enabled: false } }), STOOD_DOWN);
  assert.ok(run({ env: { ENGRAM_AUTOFIRE: "1" } }).verdict);
});

test("ENGRAM_CHAIN_RUN and a pending auto torch skip without touching the counter", () => {
  const withState = { ...ARMED, count: 2, lastNext: "Next: old" };
  assert.deepEqual(run({ env: { ENGRAM_CHAIN_RUN: "1" }, state: withState, message: TORCH }), STOOD_DOWN);
  assert.deepEqual(run({ pendingAuto: true, message: "no next here", state: withState }), STOOD_DOWN);
});

test("torch cases skip outside Wave with working sendinput", () => {
  assert.deepEqual(run({ message: TORCH, canTorch: () => false, state: ARMED }), WAVE_SKIP);
});

test("a plain Next at or past the pause cut with no Wave stops at the cut instead of running inline", () => {
  assert.deepEqual(run({ tokens: 200_000, canTorch: () => false, state: ARMED }), WAVE_SKIP);
  assert.deepEqual(run({ tokens: 150_000, canTorch: () => false, state: ARMED }), WAVE_SKIP);
});

test("a plain Next past the pause cut with no Wave never blocks, whatever the arm config", () => {
  const noWave = { tokens: 200_000, canTorch: () => false };
  assert.deepEqual(run({ ...noWave, state: FRESH }), { ...NONE, state: null });
  for (const cfg of [{ ...CFG, inline_requires_arm: false }, { ...CFG, inline_requires_arm: false, torch_requires_arm: false }]) {
    assert.equal(run({ ...noWave, state: FRESH, cfg }).verdict, null);
  }
});

test("a plain Next past the pause cut with a Wave pane is still a torch, and canTorch is not read below the cut", () => {
  assert.match(run({ tokens: 200_000, canTorch: () => true }).verdict.reason, /torch:torch/);
  let reads = 0;
  run({ tokens: 1000, canTorch: () => { reads++; return true; } });
  assert.equal(reads, 0);
});

const probeCounter = () => {
  const probe = { reads: 0, canTorch: () => { probe.reads++; return true; } };
  return probe;
};

test("canTorch is not probed for an unarmed past-cut plain Next with the default config", () => {
  const probe = probeCounter();
  assert.deepEqual(run({ tokens: 200_000, state: FRESH, canTorch: probe.canTorch }), { ...NONE });
  assert.equal(probe.reads, 0);
});

test("canTorch is not probed for an armed past-cut parked Next", () => {
  const probe = probeCounter();
  const { verdict } = run({ message: "Done.\n\nNext: push the branch.", tokens: 200_000, canTorch: probe.canTorch });
  assert.match(verdict.reason, /needs Sam/);
  assert.equal(probe.reads, 0);
});

test("an unarmed past-cut plain Next with torch_requires_arm false still probes once and fires a torch", () => {
  const probe = probeCounter();
  const { verdict } = run({ tokens: 200_000, state: FRESH, cfg: { ...CFG, torch_requires_arm: false }, canTorch: probe.canTorch });
  assert.match(verdict.reason, /torch:torch/);
  assert.equal(probe.reads, 1);
});

test("a torch Next holds without blocking while background tasks are open", () => {
  const held = run({ message: TORCH, tasksOpen: () => true, state: ARMED });
  assert.equal(held.verdict, null);
  assert.equal(held.state.heldTorch, "Next 🔦 (migrate): run the migration tests.");
  assert.equal(held.state.count, 0);
});

const PAST_CUT = 200_000;
const PLAIN_TEXT = "Next: run the migration tests.";

test("a plain Next past the pause cut holds like a torch Next while tasks are open: no block, heldTorch set, one notice", () => {
  const held = run({ tokens: PAST_CUT, tasksOpen: () => true, openTaskIds: () => ["aaa"], state: ARMED });
  assert.equal(held.verdict, null);
  assert.deepEqual([held.state.heldTorch, held.state.heldNoticed, held.state.count, held.state.lastNext, held.state.handoff], [PLAIN_TEXT, PLAIN_TEXT, 0, null, false]);
  assert.match(held.notice, /holding "Next: run the migration tests\."/);
  assert.match(held.notice, /aaa/);
});

test("a held plain Next repeated past the cut while tasks are open stays held without a second notice", () => {
  const first = run({ tokens: PAST_CUT, tasksOpen: () => true, state: ARMED });
  const again = run({ tokens: PAST_CUT, tasksOpen: () => true, state: first.state });
  assert.equal(again.verdict, null);
  assert.equal("notice" in again, false);
  assert.deepEqual([again.state.heldTorch, again.state.heldNoticed], [PLAIN_TEXT, PLAIN_TEXT]);
});

test("a held plain Next fires as a torch once tasks close, whether repeated or on a quiet notification turn", () => {
  const held = run({ tokens: PAST_CUT, tasksOpen: () => true, state: ARMED }).state;
  const repeated = run({ tokens: PAST_CUT, tasksOpen: () => false, state: held });
  assert.match(repeated.verdict.reason, /torch:torch/);
  assert.deepEqual([repeated.state.heldTorch, repeated.state.handoff, repeated.state.count, repeated.state.lastNext], [null, true, 1, PLAIN_TEXT]);
  const quiet = run({ message: "Agent finished.", state: { ...held, notificationTurn: true }, stopHookActive: false });
  assert.match(quiet.verdict.reason, /torch:torch/);
  assert.ok(quiet.verdict.reason.includes(PLAIN_TEXT));
  assert.deepEqual([quiet.state.heldTorch, quiet.state.handoff, quiet.state.count, quiet.state.lastNext], [null, true, 1, PLAIN_TEXT]);
});

test("an unarmed pane with torch_requires_arm false runs a past-cut plain Next inline while tasks are open, never holding it", () => {
  const cfg = { ...CFG, inline_requires_arm: false, torch_requires_arm: false };
  const out = run({ cfg, tokens: PAST_CUT, tasksOpen: () => true, state: FRESH, stopHookActive: false });
  assert.match(out.verdict.reason, /inline/);
  assert.doesNotMatch(out.verdict.reason, /torch:torch/);
  assert.deepEqual([out.state.heldTorch, out.state.handoff, out.state.count, out.state.lastNext], [null, false, 1, PLAIN_TEXT]);
  assert.equal("notice" in out, false);
});

test("a held plain Next resumed at max_chain gets the held torch cap handling", () => {
  const held = { ...ARMED, heldTorch: PLAIN_TEXT, run: "/r", count: CFG.max_chain };
  const { verdict, state, end, endState } = run({ message: "Done.", state: held, tasksOpen: () => false });
  assert.equal(verdict, null);
  assert.equal(end, "cap");
  assert.deepEqual([state.run, state.heldTorch, state.count], [null, null, 0]);
  assert.deepEqual(endState.parked.map((p) => p.text), [PLAIN_TEXT]);
  const noRun = run({ message: "Done.", state: { ...held, run: null }, tasksOpen: () => false });
  assert.deepEqual([noRun.verdict, noRun.end, noRun.state.heldTorch], [null, null, null]);
});

test("a held plain Next resumed with a failed Wave check hands the line to Sam verbatim, without counting", () => {
  const held = { ...ARMED, heldTorch: PLAIN_TEXT };
  const { verdict, state } = run({ message: "Done.", state: held, tasksOpen: () => false, canTorch: () => false });
  assert.equal(verdict.decision, "block");
  assert.ok(verdict.reason.includes("Wave check failed"));
  assert.ok(verdict.reason.includes(PLAIN_TEXT));
  assert.deepEqual([state.count, state.lastNext, state.heldTorch, state.handoff], [0, PLAIN_TEXT, null, false]);
});

test("a plain Next below the cut still runs inline while tasks are open, and never holds", () => {
  const below = run({ tokens: CFG.pause_cut_tokens - 1, tasksOpen: () => true, state: ARMED });
  assert.match(below.verdict.reason, /inline/);
  assert.deepEqual([below.state.heldTorch, below.state.handoff, below.state.count], [null, false, 1]);
  assert.equal("notice" in below, false);
});

test("holding a torch Next asks for one notice naming the running tasks, and not again on a later Stop while still held", () => {
  const first = run({ message: TORCH, tasksOpen: () => true, openTaskIds: () => ["aaa", "bbb"], state: ARMED });
  assert.match(first.notice, /aaa, bbb/);
  assert.match(first.notice, /migrate/);
  assert.equal(first.state.heldNoticed, "Next 🔦 (migrate): run the migration tests.");
  const again = run({ message: TORCH, tasksOpen: () => true, openTaskIds: () => ["aaa"], state: first.state });
  assert.equal(again.verdict, null);
  assert.equal("notice" in again, false);
  assert.equal(again.state.heldTorch, "Next 🔦 (migrate): run the migration tests.");
});

test("holding a torch Next on an unreadable transcript says so instead of claiming tasks are running", () => {
  const held = run({ message: TORCH, tasksOpen: () => true, openTaskIds: () => null, state: ARMED });
  assert.match(held.notice, /could not read the session transcript/);
  assert.doesNotMatch(held.notice, /still running/);
  assert.equal(held.state.heldTorch, "Next 🔦 (migrate): run the migration tests.");
});

test("a different torch Next held later gets its own notice", () => {
  const first = run({ message: TORCH, tasksOpen: () => true, state: ARMED });
  const other = run({ message: "Done.\n\nNext 🔦 (other): do the other thing.", tasksOpen: () => true, state: first.state });
  assert.match(other.notice, /other/);
});

test("a human turn, a disarm, a closed run and a fired torch all reset the notice", () => {
  const noticed = { ...HELD, heldNoticed: HELD.heldTorch };
  assert.equal(run({ message: "Done.", state: noticed, stopHookActive: false }).state.heldNoticed, null);
  assert.equal(run({ message: "Done.", state: { ...noticed, run: "/r" }, stopped: true }).state.heldNoticed, null);
  assert.equal(run({ message: PLAIN, state: { ...noticed, count: 3 }, stopHookActive: true }).state.heldNoticed, null);
  const fired = run({ message: "Agent finished.", state: { ...noticed, notificationTurn: true }, stopHookActive: false });
  assert.deepEqual([fired.state.heldTorch, fired.state.heldNoticed], [null, null]);
});

const HELD = { ...ARMED, heldTorch: "Next 🔦 (migrate): run the migration tests." };

test("a held torch fires on the first later Stop with no open task, even a quiet notification turn with no Next", () => {
  const quiet = run({ message: "Agent finished.", state: { ...HELD, notificationTurn: true }, stopHookActive: false });
  assert.match(quiet.verdict.reason, /torch:torch/);
  assert.match(quiet.verdict.reason, /migrate/);
  assert.deepEqual([quiet.state.heldTorch, quiet.state.handoff, quiet.state.count], [null, true, 1]);
  assert.match(run({ message: undefined, state: { ...HELD, notificationTurn: true }, stopHookActive: false }).verdict.reason, /torch:torch/);
});

test("a repeated held torch Next that fires once tasks close clears the held notice", () => {
  const noticed = { ...HELD, heldNoticed: HELD.heldTorch };
  const fired = run({ message: TORCH, state: noticed, stopHookActive: true, tasksOpen: () => false });
  assert.equal(fired.verdict.decision, "block");
  assert.match(fired.verdict.reason, /torch:torch/);
  assert.deepEqual([fired.state.heldTorch, fired.state.heldNoticed], [null, null]);
});

test("a held torch keeps waiting while tasks are open", () => {
  assert.deepEqual(run({ message: "Still waiting.", state: { ...HELD, notificationTurn: true }, stopHookActive: false, ...OPEN }), NONE);
});

test("a held torch at max_chain ends the run at the cap instead of firing", () => {
  const out = run({ message: "Done.", state: { ...HELD, count: CFG.max_chain, run: "/r" }, stopHookActive: true });
  const { verdict, state, end } = out;
  assert.equal(verdict, null);
  assert.equal(end, "cap");
  assert.deepEqual([state.run, state.heldTorch, state.heldNoticed, state.count], [null, null, null, 0]);
  assert.equal("notice" in out, false);
});

test("a held torch cut by the cap is handed to the run end as a parked entry", () => {
  const parked = [{ text: "Next: push main.", ts: 1 }];
  const { state, endState } = run({ message: "Done.", state: { ...HELD, count: CFG.max_chain, run: "/r", parked }, stopHookActive: true, now: 42 });
  assert.deepEqual(endState.parked, [...parked, { text: HELD.heldTorch, ts: 42 }]);
  assert.deepEqual(state.parked, []);
});

test("real run: a held torch cut by the cap lands in the run's parked.jsonl", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-cap" };
  armHook(s, "auto torch", pane);
  const file = join(s.cfg, "engram-autofire", readdirSync(join(s.cfg, "engram-autofire"))[0]);
  const runDir = join(s.base, "run");
  mkdirSync(runDir);
  writeFileSync(join(runDir, "run.json"), "{}");
  writeFileSync(file, JSON.stringify({ ...HELD, version: 2, count: 1000, run: runDir, gen: 2, session: "s1" }));
  assert.deepEqual(hook(s, { last_assistant_message: "Done.", stop_hook_active: true }, pane), { systemMessage: "auto-torch paused after 2 generations: max_chain (10) reached" });
  const lines = readFileSync(join(runDir, "parked.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.gen, l.text]), [[2, HELD.heldTorch]]);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).run, null);
});

test("real run: a run already ended sends no end notice, so the chat gets no end line either", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-ended" };
  armHook(s, "auto torch", pane);
  const file = join(s.cfg, "engram-autofire", readdirSync(join(s.cfg, "engram-autofire"))[0]);
  const runDir = join(s.base, "run");
  mkdirSync(runDir);
  writeFileSync(join(runDir, "run.json"), "{}");
  writeFileSync(join(runDir, "ENDED"), JSON.stringify({ reason: "stop", gens: 2, ts: 1 }));
  writeFileSync(file, JSON.stringify({ ...HELD, version: 2, count: 1000, run: runDir, gen: 2, session: "s1" }));
  assert.equal(hook(s, { last_assistant_message: "Done.", stop_hook_active: true }, pane), null);
  const [entry] = readFileSync(join(s.cfg, "engram-autofire-log", "decisions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(entry.decision, "end:cap");
});

test("real run: a disabled hook with an armed held torch prints nothing and logs nothing", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-off" };
  armHook(s, "auto torch", pane);
  const file = join(s.cfg, "engram-autofire", readdirSync(join(s.cfg, "engram-autofire"))[0]);
  writeFileSync(file, JSON.stringify({ ...HELD, version: 2, session: "s1" }));
  assert.equal(hook(s, { last_assistant_message: "Done.", stop_hook_active: true }, { ...pane, ENGRAM_AUTOFIRE: "0" }), null);
  assert.equal(existsSync(join(s.cfg, "engram-autofire-log", "decisions.jsonl")), false);
});

test("a held torch cut by the cap with parked steps but no run dir stays visible in the decide result", () => {
  const { end, endState } = run({ message: "Done.", state: { ...HELD, count: CFG.max_chain, parked: [{ text: "Next: push main.", ts: 1 }] }, stopHookActive: true });
  assert.equal(end, "cap");
  assert.equal(endState.heldTorch, HELD.heldTorch);
});

test("a held torch at max_chain with no run open is dropped without ending a run, and the notice names it and the cap", () => {
  const { verdict, state, end, notice } = run({ message: "Done.", state: { ...HELD, count: CFG.max_chain, heldNoticed: HELD.heldTorch }, stopHookActive: true });
  assert.equal(verdict, null);
  assert.equal(end, null);
  assert.deepEqual([state.heldTorch, state.heldNoticed, state.armed], [null, null, true]);
  assert.equal(notice, `auto-torch: dropped held "${HELD.heldTorch}": max_chain (${CFG.max_chain}) reached; auto-torch paused.`);
});

test("decide marks the facts the status line reads: a stand-down, a hold, a drop, a Wave-check skip and a Wave-check block", () => {
  assert.deepEqual(run({ env: { ENGRAM_AUTOFIRE: "0" }, state: HELD }), STOOD_DOWN);
  assert.deepEqual(run({ pendingAuto: true, state: HELD }), STOOD_DOWN);

  const held = run({ message: TORCH, ...OPEN });
  assert.deepEqual([held.hold, held.noticeKind, held.skip, held.blockedBy], [true, "hold", undefined, undefined]);
  const carried = run({ message: TORCH, state: { ...HELD, heldNoticed: HELD.heldTorch }, ...OPEN });
  assert.deepEqual([carried.hold, carried.notice], [true, undefined]);

  const dropped = run({ message: "Done.", state: { ...HELD, count: CFG.max_chain }, stopHookActive: true });
  assert.deepEqual([dropped.noticeKind, dropped.hold], ["drop", undefined]);

  const blocked = run({ message: "Done.", state: HELD, stopHookActive: true, canTorch: () => false });
  assert.deepEqual([blocked.verdict.decision, blocked.blockedBy, blocked.skip], ["block", "wave-check-failed", undefined]);

  const unarmed = run({ message: TORCH, state: FRESH, cfg: { ...CFG, torch_requires_arm: false }, canTorch: () => false });
  assert.equal(unarmed.skip, undefined);
});

test("a held torch equal to the last fired Next is dropped, not fired again", () => {
  const { verdict, state, end } = run({ message: "Done.", state: { ...HELD, lastNext: HELD.heldTorch, heldNoticed: HELD.heldTorch }, stopHookActive: true });
  assert.equal(verdict, null);
  assert.equal(end, null);
  assert.deepEqual([state.heldTorch, state.heldNoticed, state.armed], [null, null, true]);
});

test("a held torch does not fire when the pane is no longer armed", () => {
  assert.equal(run({ message: "Done.", state: { ...HELD, armed: false }, stopHookActive: true }).verdict, null);
});

test("a held torch whose tasks closed with a failed Wave check blocks to hand the step to Sam verbatim, without counting", () => {
  const { verdict, state, end } = run({ message: "Done.", state: HELD, stopHookActive: true, canTorch: () => false });
  assert.equal(verdict.decision, "block");
  assert.match(verdict.reason, /Wave check failed/);
  assert.ok(verdict.reason.includes(HELD.heldTorch));
  assert.equal(end, null);
  assert.deepEqual([state.count, state.lastNext, state.heldTorch, state.heldNoticed, state.handoff], [0, HELD.heldTorch, null, null, false]);
});

test("the verbatim held line re-emitted after a failed Wave check goes idle, even when the Wave check now passes", () => {
  const { state } = run({ message: "Done.", state: HELD, stopHookActive: true, canTorch: () => false });
  const message = `Done.\n\n${HELD.heldTorch}`;
  for (const canTorch of [() => false, () => true]) {
    const reemitted = run({ message, state, stopHookActive: true, canTorch });
    assert.deepEqual([reemitted.verdict, reemitted.end], [null, null]);
  }
});

test("the failed Wave check is recorded in the state, whatever an earlier torch left in handoff", () => {
  const { state } = run({ message: "Done.", state: HELD, canTorch: () => false });
  assert.equal(state.waveCheckFailed, true);
  const afterEarlierTorch = run({ message: "Done.", state: { ...HELD, handoff: true }, canTorch: () => false });
  const reemitted = run({ message: `Done.\n\n${HELD.heldTorch}`, state: afterEarlierTorch.state, canTorch: () => true });
  assert.deepEqual([reemitted.verdict, reemitted.end], [null, null]);
});

test("a plain held Next re-emitted after a failed Wave check goes idle, and a different Next after it blocks again", () => {
  const held = { ...ARMED, heldTorch: "Next: run the migration tests." };
  const { state } = run({ message: "Done.", state: held, canTorch: () => false });
  const reemitted = run({ message: "Done.\n\nNext: run the migration tests.", state, tokens: 200_000 });
  assert.deepEqual([reemitted.verdict, reemitted.end], [null, null]);
  const other = run({ message: "Done.\n\nNext: lint the repo.", state });
  assert.equal(other.verdict.decision, "block");
  assert.equal(other.state.waveCheckFailed, false);
  assert.equal(run({ message: "Done.\n\nNext: lint the repo.", state: other.state }).end, "parked");
});

test("pane state keeps the failed Wave check through readState", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-wave-state-"));
  const path = join(dir, "s.json");
  writeFileSync(path, JSON.stringify({ armed: true, waveCheckFailed: true }));
  assert.equal(readState(path).waveCheckFailed, true);
  writeFileSync(path, JSON.stringify({ armed: true, waveCheckFailed: "yes" }));
  assert.equal(readState(path).waveCheckFailed, false);
});

test("a failed Wave check at max_chain - 1 does not push the follow-up Stop into the cap", () => {
  const held = { ...HELD, count: CFG.max_chain - 1, run: "/r" };
  const { verdict, state } = run({ message: "Done.", state: held, stopHookActive: true, canTorch: () => false });
  assert.equal(verdict.decision, "block");
  const followUp = run({ message: `Done.\n\n${HELD.heldTorch}`, state, stopHookActive: true, canTorch: () => false });
  assert.deepEqual([followUp.verdict, followUp.end], [null, null]);
});

test("a human turn clears a held torch", () => {
  const { verdict, state } = run({ message: "Done.", state: HELD, stopHookActive: false });
  assert.equal(verdict, null);
  assert.equal(state.heldTorch, null);
});

const OPEN = { tasksOpen: () => true, openTaskIds: () => ["aaa"] };

test("a continuation Stop with no Next keeps a held torch, its notice and the run while tasks are open", () => {
  const held = { ...HELD, heldNoticed: HELD.heldTorch, run: "/r" };
  for (const message of ["Still waiting.", undefined]) {
    const { verdict, state, end } = run({ message, state: held, stopHookActive: true, ...OPEN });
    assert.equal(verdict, null);
    assert.equal(end, null);
    const kept = state ?? held;
    assert.deepEqual([kept.heldTorch, kept.heldNoticed, kept.run, kept.armed], [held.heldTorch, held.heldTorch, "/r", true]);
  }
});

test("the held torch kept through a continuation Stop re-fires once tasks close", () => {
  const held = { ...HELD, heldNoticed: HELD.heldTorch, run: "/r" };
  const kept = run({ message: "Still waiting.", state: held, stopHookActive: true, ...OPEN }).state ?? held;
  const fired = run({ message: "Done.", state: kept, stopHookActive: true, tasksOpen: () => false });
  assert.match(fired.verdict.reason, /torch:torch/);
  assert.deepEqual([fired.state.heldTorch, fired.state.handoff, fired.end], [null, true, null]);
});

test("a human turn still clears a held torch while tasks are open, even right after a handoff", () => {
  for (const state of [HELD, { ...HELD, handoff: true }]) {
    const out = run({ message: "Done.", state, stopHookActive: false, ...OPEN }).state;
    assert.deepEqual([out.heldTorch, out.heldNoticed], [null, null]);
  }
});

test("an unreadable transcript does not keep a held torch through a continuation Stop", () => {
  const { state } = run({ message: "Done.", state: { ...HELD, run: "/r" }, stopHookActive: true, tasksOpen: () => true, openTaskIds: () => null });
  assert.deepEqual([state.heldTorch, state.run], [null, null]);
});

test("a parked armed run with a held torch still ends parked on a continuation Stop", () => {
  const parked = { ...HELD, run: "/r", parked: [{ text: "Next: push it", ts: 1 }] };
  for (const message of ["Done.", undefined]) {
    const { state, end } = run({ message, state: parked, stopHookActive: true, ...OPEN });
    assert.equal(end, "parked");
    assert.equal(state.heldTorch, null);
  }
});

test("a stop that carries a new Next drops the held torch", () => {
  const { verdict, state } = run({ message: PLAIN, state: HELD, stopHookActive: true });
  assert.match(verdict.reason, /inline/);
  assert.equal(state.heldTorch, null);
});

test("a held torch Next repeated on a Stop that goes idle while tasks are open stays held and fires once tasks close", () => {
  const held = { ...HELD, heldNoticed: HELD.heldTorch };
  const idle = run({ message: TORCH, state: held, stopHookActive: true, canTorch: () => false, ...OPEN });
  assert.deepEqual([idle.verdict, idle.end], [null, null]);
  const kept = idle.state ?? held;
  assert.deepEqual([kept.heldTorch, kept.heldNoticed], [HELD.heldTorch, HELD.heldTorch]);
  const fired = run({ message: "Done.", state: kept, stopHookActive: true, tasksOpen: () => false });
  assert.match(fired.verdict.reason, /torch:torch/);
  assert.ok(fired.verdict.reason.includes(HELD.heldTorch));
  assert.deepEqual([fired.state.heldTorch, fired.state.heldNoticed, fired.state.handoff], [null, null, true]);
});

test("a held torch Next repeated at max_chain with no run open and tasks open stays held", () => {
  const held = { ...HELD, heldNoticed: HELD.heldTorch, count: CFG.max_chain };
  const { verdict, end, state } = run({ message: TORCH, state: held, stopHookActive: true, ...OPEN });
  assert.deepEqual([verdict, end], [null, null]);
  const kept = state ?? held;
  assert.deepEqual([kept.heldTorch, kept.heldNoticed], [HELD.heldTorch, HELD.heldTorch]);
});

test("a held torch Next repeated with tasks closed and canTorch false drops the hold, so a later notification turn stays quiet", () => {
  const held = { ...HELD, heldNoticed: HELD.heldTorch };
  const idle = run({ message: TORCH, state: held, stopHookActive: true, canTorch: () => false, tasksOpen: () => false });
  assert.equal(idle.verdict, null);
  assert.deepEqual([idle.state.heldTorch, idle.state.heldNoticed], [null, null]);
  const later = run({ message: "Agent finished.", state: { ...idle.state, notificationTurn: true }, stopHookActive: false, canTorch: () => false });
  assert.equal(later.verdict, null);
});

test("a held torch Next repeated at max_chain with no run open and tasks closed drops the hold", () => {
  const held = { ...HELD, heldNoticed: HELD.heldTorch, count: CFG.max_chain };
  const { verdict, end, state } = run({ message: TORCH, state: held, stopHookActive: true, tasksOpen: () => false });
  assert.deepEqual([verdict, end], [null, "cap"]);
  assert.deepEqual([state.heldTorch, state.heldNoticed, state.armed], [null, null, true]);
});

test("a held torch Next repeated while tasks are still open re-holds it and keeps the notice", () => {
  const held = { ...HELD, heldNoticed: HELD.heldTorch };
  const out = run({ message: TORCH, state: held, stopHookActive: true, ...OPEN });
  assert.equal(out.notice, undefined);
  assert.deepEqual([out.state.heldTorch, out.state.heldNoticed], [HELD.heldTorch, HELD.heldTorch]);
});

test("a held torch Next repeated on an inline Stop that fires it clears the held torch", () => {
  const held = { ...HELD, heldNoticed: HELD.heldTorch };
  const { verdict, state } = run({ message: TORCH, state: held, stopHookActive: true, tasksOpen: () => false });
  assert.match(verdict.reason, /torch:torch/);
  assert.deepEqual([state.heldTorch, state.heldNoticed], [null, null]);
});

test("a different Next still clears the held torch and its notice when the Stop goes idle", () => {
  const held = { ...HELD, heldNoticed: HELD.heldTorch, count: CFG.max_chain };
  const { state } = run({ message: PLAIN, state: held, stopHookActive: true });
  assert.deepEqual([state.heldTorch, state.heldNoticed], [null, null]);
});

test("a STOP of the armed run clears a held torch", () => {
  const { state, end } = run({ message: "Done.", state: { ...HELD, run: "/r" }, stopped: true });
  assert.deepEqual([state.heldTorch, state.armed, end], [null, false, "stop"]);
});

test("a torch Next still blocks once no task is open", () => {
  assert.match(run({ message: TORCH, tasksOpen: () => false, state: ARMED }).verdict.reason, /torch:torch/);
});

test("an inline Next is unaffected by open background tasks", () => {
  assert.match(run({ tasksOpen: () => true, state: ARMED }).verdict.reason, /inline/);
});

test("open tasks are only checked for a torch verdict", () => {
  let checks = 0;
  run({ tasksOpen: () => { checks++; return true; }, state: ARMED });
  assert.equal(checks, 0);
});

test("missing final message leaves the stop and state alone", () => {
  assert.deepEqual(run({ message: undefined }), NONE);
});

test("a torch verdict needs the arm: unarmed torch and pause-cut Nexts allow the stop, armed ones block", () => {
  assert.deepEqual(run({ message: TORCH, state: FRESH }), NONE);
  assert.equal(run({ tokens: 200_000, state: FRESH }).verdict, null);
  assert.match(run({ message: TORCH, state: ARMED }).verdict.reason, /torch:torch/);
  assert.match(run({ tokens: 200_000, state: ARMED }).verdict.reason, /torch:torch/);
});

test("an inline Next needs the arm: unarmed allows the stop and leaves state alone, armed blocks inline", () => {
  assert.deepEqual(run({ state: FRESH }), NONE);
  assert.deepEqual(run({ state: FRESH, tokens: 149_999 }), NONE);
  const armed = run({ state: ARMED });
  assert.equal(armed.verdict.decision, "block");
  assert.match(armed.verdict.reason, /inline/);
  assert.doesNotMatch(armed.verdict.reason, /torch:torch/);
});

test("an unarmed human turn that ends on an inline Next still resets the chain state", () => {
  const r = run({ state: { ...FRESH, count: 2, lastNext: "Next: old" }, stopHookActive: false });
  assert.equal(r.verdict, null);
  assert.deepEqual(r.state, FRESH);
});

test("inline_requires_arm false restores inline verdicts without an arm", () => {
  const cfg = { ...CFG, inline_requires_arm: false };
  assert.match(run({ state: FRESH, cfg }).verdict.reason, /inline/);
  assert.equal(run({ state: FRESH, cfg, message: TORCH }).verdict, null);
  assert.match(run({ state: FRESH, cfg: { ...cfg, torch_requires_arm: false }, message: TORCH }).verdict.reason, /torch:torch/);
});

test("inline_requires_arm false lets an unarmed parked Next through the old park path", () => {
  const cfg = { ...CFG, inline_requires_arm: false };
  const first = run({ state: FRESH, cfg, message: "Next: push main." });
  assert.match(first.verdict.reason, /do NOT run it/);
  assert.equal(run({ state: first.state, cfg, message: "Next: push main." }).verdict, null);
});

test("torch_requires_arm false restores torch verdicts without an arm", () => {
  const cfg = { ...CFG, torch_requires_arm: false };
  assert.match(run({ message: TORCH, cfg, state: FRESH }).verdict.reason, /torch:torch/);
  assert.match(run({ tokens: 200_000, cfg, state: FRESH }).verdict.reason, /torch:torch/);
});

test("needsUser parks outward acts", () => {
  for (const t of ["push main", "Force-push the branch", "git push origin main", "merge the MR", "merge PR #12", "open a PR", "open an MR", "file a merge request", "close the PR", "gh pr create --fill",
    "merge main on the remote", "merge it on GitLab", "deploy to prod", "cut a release", "publish the package", "send an email to ops", "send the summary message", "post a comment on the ticket",
    "post the summary to Slack", "rm -rf ~/old-project", "rm -rf /tmp/build", "rm -rf ../sibling", "delete ~/Downloads/old.zip", "delete the backup under /Users/x/archive",
    "put up a PR", "make a pull request for this", "get a merge request up", "submit the MR", "raise a PR for the fix", "release v1.2.0", "gh release create v1.2", "tag and release 2.0", "ship the release",
    "post the release notes to GitHub", "post an update on the PR", "post the results to the ticket", "reply to the review thread on GitLab", "comment on the PR", "send the report to Jira",
    "delete the S3 bucket", "drop the prod table", "delete /tmp/x", "remove the staging database", "wipe the production cluster", "rm -rf dist; rm -rf ~/cache", "rm --recursive ~/x", "rm ~/notes.txt", "rm build && rm -rf /var/tmp/x",
    "redeploy to prod", "ship it to production", "ship the build to customers", "redeploy the app", "close the PR", "merge the PR", "update the PR description"]) {
    assert.equal(needsUser(`Next: ${t}`), true, t);
  }
});

test("needsUser lets local work run: local deletes, builds, merges, fast-forwards, branch cleanup", () => {
  for (const t of ["run the migration tests", "fix the sender class", "rename the postgres helper", "add a dropdown", "lint the repo",
    "delete the temp file", "release build", "make a release build", "build the release candidate", "drop the unused column", "drop the table", "review PR comments", "fast-forward main",
    "merge main into the branch", "merge the feature branch locally", "git reset --hard HEAD~1", "rm -rf build", "rm -rf node_modules dist", "delete the old branch", "delete the merged branch on origin",
    "delete the merged branches locally and on origin", "write the release notes", "fix the deployment script", "post-process the output",
    "update the file in the PR", "create the test for PR feedback", "address the PR feedback", "read PR comments", "delete the temp/scratch file", "drop the unused column in the migration", "process the output", "remove the unused import",
    "rm -rf build; rm -rf dist", "rm --recursive build", "write the release notes for the next version", "fix the release script"]) {
    assert.equal(needsUser(`Next: ${t}`), false, t);
  }
  assert.equal(needsUser("Next 🔦 (release): run the tests"), false);
});

test("a local Next is run, not parked, in an armed pane", () => {
  for (const t of ["delete the temp file.", "release build.", "drop the unused column.", "review PR comments.", "fast-forward main."]) {
    const { verdict, state } = run({ message: `Done.\n\nNext: ${t}`, state: ARMED });
    assert.match(verdict.reason, /run this Next now, inline/, t);
    assert.deepEqual(state.parked, [], t);
  }
});

test("an outward Next is parked in an armed pane", () => {
  for (const t of ["push main.", "open a PR.", "merge the MR.", "deploy to prod.", "send an email to ops.", "rm -rf ~/old."]) {
    const { verdict, state } = run({ message: `Done.\n\nNext: ${t}`, state: ARMED });
    assert.match(verdict.reason, /do NOT run it/, t);
    assert.equal(state.parked.length, 1, t);
  }
});

const VERIFY_MESSAGE = "Fixed the button handler.\n\nNext: Sam, check whether the button now triggers the save.";

test("verify-first: a Next asking Sam to check blocks once per turn with a run-it-yourself reason", () => {
  const first = run({ message: VERIFY_MESSAGE, state: ARMED, stopHookActive: false });
  assert.equal(first.verdict.decision, "block");
  assert.match(first.verdict.reason, /Try it first: run the check yourself \(headless run, screenshot, log\)/);
  assert.match(first.verdict.reason, /physical or credential step, leave it, batch it with everything else Sam must do, and list what to watch for first/);
  assert.equal(first.state.count, 0);
  const second = run({ message: VERIFY_MESSAGE, state: first.state, stopHookActive: true });
  assert.doesNotMatch(second.verdict?.reason ?? "", /Try it first/);
});

test("real run: the verify-first flag survives in the state file so the follow-up stop parks", () => {
  const s = scaffold();
  const input = { last_assistant_message: VERIFY_MESSAGE, transcript_path: transcript(s, 5000) };
  const pane = { WAVETERM_BLOCKID: "blk-vf" };
  armHook(s, "auto torch", pane);
  assert.match(hook(s, input, pane).reason, /Try it first/);
  assert.match(hook(s, { ...input, stop_hook_active: true }, pane).reason, /do NOT run it/);
});

test("verify-first does not run while disarmed, and still runs when inline_requires_arm is off", () => {
  const disarmed = run({ message: VERIFY_MESSAGE, state: FRESH, stopHookActive: false });
  assert.equal(disarmed.verdict, null);
  const open = run({ message: VERIFY_MESSAGE, state: FRESH, stopHookActive: false, cfg: { ...CFG, inline_requires_arm: false } });
  assert.match(open.verdict.reason, /Try it first/);
});

test("after verify-first fired this turn, the follow-up stop parks the same check-Next instead of running it inline", () => {
  const first = run({ message: VERIFY_MESSAGE, state: ARMED, stopHookActive: false });
  assert.equal(first.state.verifyFirst, true);
  const second = run({ message: VERIFY_MESSAGE, state: first.state, stopHookActive: true });
  assert.match(second.verdict.reason, /do NOT run it/);
  assert.doesNotMatch(second.verdict.reason, /run this Next now|Try it first/);
  assert.deepEqual(second.state.parked.map((p) => p.text), [VERIFY_MESSAGE.split("\n\n")[1]]);
  const third = run({ message: VERIFY_MESSAGE, state: second.state, stopHookActive: true });
  assert.equal(third.verdict, null);
});

test("after verify-first, a follow-up Next that no longer asks Sam to check runs inline, and a new human turn clears the flag", () => {
  const first = run({ message: VERIFY_MESSAGE, state: ARMED, stopHookActive: false });
  assert.match(run({ message: PLAIN, state: first.state, stopHookActive: true }).verdict.reason, /run this Next now, inline/);
  const human = run({ message: PLAIN, state: first.state, stopHookActive: false });
  assert.equal(human.state.verifyFirst, undefined);
});

test("asksUserToCheck reads request forms addressed to Sam or you, not mentions of Sam, tests, or what you see", () => {
  for (const t of ["Sam, check whether the button triggers.", "Sam to confirm the screenshot.", "you test the export on your phone.", "can you check the log for the error?", "please verify the build works.", "let me know if it works.", "Sam, please try it on the device."]) {
    assert.equal(asksUserToCheck(`Done.\n\nNext: ${t}`, CFG), true, t);
  }
  for (const t of ["tell Sam the test results", "rerun the test you wrote, then test again", "fix what you see in the log", "Sam's test suite: add a case", "confirm the retention window with Sam.", "run the migration tests."]) {
    assert.equal(asksUserToCheck(`Done.\n\nNext: ${t}`, CFG), false, t);
  }
});

test("verify-first catches a question-form Next that findNext skips, and the other check verbs", () => {
  for (const next of ["Next: can you check the log for the error?", "Next: you test the export on your phone.", "Next: Sam to confirm the screenshot looks right.", "Next: please verify the build works.", "Next: let me know if it works."]) {
    const { verdict } = run({ message: `Done.\n\n${next}`, state: ARMED, stopHookActive: false });
    assert.match(verdict.reason, /Try it first/, next);
  }
});

test("verify-first does not fire on a physical step, a plain Next, or a notification turn", () => {
  for (const next of ["Next: plug in the device.", "Next: run the migration tests.", "Next: confirm the retention window with Sam."]) {
    const { verdict } = run({ message: `Done.\n\n${next}`, state: ARMED, stopHookActive: false });
    assert.doesNotMatch(verdict?.reason ?? "", /Try it first/, next);
  }
  const quiet = run({ message: VERIFY_MESSAGE, state: { ...ARMED, notificationTurn: true }, stopHookActive: false });
  assert.doesNotMatch(quiet.verdict?.reason ?? "", /Try it first/);
});

test("a Next that needs Sam is parked: blocked with a park reason, never run, never a torch", () => {
  const { verdict, state, end } = run({ message: "Done.\n\nNext: push main to GitLab.", state: ARMED });
  assert.equal(verdict.decision, "block");
  assert.match(verdict.reason, /do NOT run it/);
  assert.match(verdict.reason, /Park it per the auto-fire park policy/);
  assert.match(verdict.reason, /Next: push main to GitLab\./);
  assert.doesNotMatch(verdict.reason, /torch:torch|run this Next now/);
  assert.equal(end, null);
  assert.equal(state.handoff, false);
  assert.deepEqual(state.parked.map((p) => p.text), ["Next: push main to GitLab."]);
  const torchy = run({ message: "Next 🔦 (ship): merge the MR.", state: ARMED, tokens: 200_000 });
  assert.match(torchy.verdict.reason, /do NOT run it/);
  assert.equal(torchy.state.handoff, false);
});

test("the parked Next coming back lets the stop through, and ends an armed run on parked steps, still armed", () => {
  const first = run({ message: "Next: push main.", state: ARMED });
  const again = run({ message: "Parked: nothing else.\nNext: push main.", state: first.state });
  assert.equal(again.verdict, null);
  assert.equal(again.end, "parked");
  assert.deepEqual([again.state.armed, again.state.run, again.state.gen, again.state.parked], [true, null, 1, []]);
});

test("an unarmed parked Next gets no block: nothing is auto-running, so there is nothing to park", () => {
  assert.deepEqual(run({ message: "Done.\n\nNext: push main to GitLab.", state: FRESH }), NONE);
  assert.deepEqual(run({ message: "Next 🔦 (ship): merge the MR.", state: FRESH, tokens: 200_000 }), NONE);
});

test("a parked Next closing the turn after other work is let through even when the last block was another Next", () => {
  const parked = run({ message: "Next: push main.", state: ARMED });
  const other = run({ message: "Next: run the tests.", state: parked.state });
  assert.match(other.verdict.reason, /inline/);
  const closing = run({ message: "Next: Push main", state: other.state });
  assert.equal(closing.verdict, null);
  assert.equal(closing.end, "parked");
});

test("a stop with nothing after a parked step ends the armed run on parked steps", () => {
  const parked = run({ message: "Next: push main.", state: { ...ARMED, run: "/r" } });
  assert.equal(run({ message: "", state: parked.state }).end, "parked");
  assert.equal(run({ message: "Waiting on you for the push.", state: parked.state }).end, "parked");
});

test("an armed turn with no Next holds the arm only on a closing Queued line over open or unreadable tasks, and the hold keeps the chain count", () => {
  const QUEUED_LINE = "0 of 2 back.\n\n\u23f3 Queued: merge both branches.";
  const armed = { ...ARMED, count: 2, run: "/r" };
  const held = (over) => {
    const out = run({ state: armed, ...over });
    assert.deepEqual([out.verdict, out.end, out.notice], [null, null, undefined]);
    return out.state ?? armed;
  };
  for (const openTaskIds of [() => ["a1"], () => null]) {
    assert.deepEqual([true, 2], (({ armed, count }) => [armed, count])(held({ message: QUEUED_LINE, stopHookActive: true, openTaskIds })));
    assert.deepEqual([true, 2], (({ armed, count }) => [armed, count])(held({ message: QUEUED_LINE, state: { ...armed, handoff: true }, stopHookActive: false, openTaskIds })));
    assert.equal(held({ message: QUEUED_LINE, stopHookActive: false, openTaskIds }).armed, true);
  }
  assert.deepEqual([held({ message: "0 of 2 back.\n\n**\u23f3 Queued:** merge.", stopHookActive: false, openTaskIds: () => ["a1"] }).armed], [true]);
  const handoffStop = held({ message: QUEUED_LINE, state: { ...armed, handoff: true, heldTorch: "Next: x", lastNext: "Next: y" }, stopHookActive: false, tasksOpen: () => true, openTaskIds: () => ["a1"] });
  assert.deepEqual([handoffStop.count, handoffStop.handoff, handoffStop.heldTorch, handoffStop.lastNext], [2, false, null, "Next: y"]);
});

test("an armed turn with no Next ends finished when tasks are known closed or no Queued line closes the message", () => {
  const QUEUED_LINE = "0 of 2 back.\n\n\u23f3 Queued: merge both branches.";
  const armed = { ...ARMED, count: 2, run: "/r" };
  for (const stopHookActive of [true, false]) {
    assert.equal(run({ message: QUEUED_LINE, state: armed, stopHookActive, openTaskIds: () => [] }).end, "finished");
    assert.equal(run({ message: "0 of 2 back.", state: armed, stopHookActive, ...OPEN }).end, "finished");
    assert.equal(run({ message: "0 of 2 back.", state: armed, stopHookActive, openTaskIds: () => null }).end, "finished");
    assert.equal(run({ message: "\u23f3 Queued: merge.\nStill waiting on them.", state: armed, stopHookActive, openTaskIds: () => ["a1"] }).end, "finished");
  }
  assert.equal(run({ message: "0 of 2 back.", state: { ...ARMED, count: 1 } }).end, "finished");
});

test("a closing Queued line over open tasks keeps the arm and the parked list after a Next was parked", () => {
  const message = "0 of 2 back: dashboard-split unit 2 is running as two coders (the file move, and the README/INSTALL split).\n\n\u23f3 Queued: commit, review, fix-pass and merge both, then run each plugin's full suite once on `audit-2026-12`.";
  const parkedNext = { text: "Next \u{1F526} (new session): run the dashboard split.", ts: 1 };
  const armed = { ...ARMED, count: 1, run: "/r", lastNext: parkedNext.text, parked: [parkedNext] };
  const stays = (out) => {
    assert.deepEqual([out.verdict, out.end], [null, null]);
    const state = out.state ?? armed;
    assert.deepEqual([state.armed, state.count, state.run, state.parked], [true, 1, "/r", [parkedNext]]);
  };
  stays(run({ message, state: armed, stopHookActive: true, openTaskIds: () => ["a1", "a2"] }));
  stays(run({ message, state: armed, stopHookActive: true, openTaskIds: () => null }));
});

test("a kept-armed parked run ends parked on the notification turn that finds the tasks done", () => {
  const parkedNext = { text: "Next: push main.", ts: 1 };
  const armed = { ...ARMED, count: 1, run: "/r", parked: [parkedNext] };
  const kept = run({ message: "0 of 2 back.\n\n\u23f3 Queued: merge both.", state: armed, stopHookActive: true, openTaskIds: () => ["a1"] });
  assert.equal(kept.end, null);
  const notified = { ...armed, notificationTurn: true };
  const done = run({ ...FIRST_STOP, message: "Both merged; suites green.", state: notified, openTaskIds: () => [] });
  assert.deepEqual([done.verdict, done.end, done.state.armed], [null, "parked", true]);
  assert.deepEqual(done.endState.parked, [parkedNext]);
  assert.deepEqual(run({ ...FIRST_STOP, message: "Both merged.\n\u23f3 Queued: more.", state: notified, openTaskIds: () => ["a1"] }), NONE);
  const withNext = run({ ...FIRST_STOP, message: "Both merged.\n\nNext: run the migration tests.", state: notified, openTaskIds: () => [] });
  assert.deepEqual([withNext.verdict, withNext.end], [null, "parked"]);
  assert.deepEqual(withNext.endState.parked.map((p) => p.text), ["Next: push main.", "Next: run the migration tests."]);
});

test("a stop after a parked Next still ends parked when tasks are known closed or no Queued line closes the message", () => {
  const message = "0 of 2 back.\n\n\u23f3 Queued: merge both.";
  const armed = { ...ARMED, count: 1, run: "/r", parked: [{ text: "Next: push main.", ts: 1 }] };
  assert.equal(run({ message, state: armed, stopHookActive: true, openTaskIds: () => [] }).end, "parked");
  assert.equal(run({ message: "0 of 2 back.", state: armed, stopHookActive: true, openTaskIds: () => ["a1"] }).end, "parked");
});

test("a Queued line leaves an unarmed pane as it was and is not a Next", () => {
  const unarmed = run({ message: "Waiting.\n\n\u23f3 Queued: merge.", state: FRESH, stopHookActive: false });
  assert.deepEqual([unarmed.verdict, unarmed.end, unarmed.state?.armed ?? false], [null, null, false]);
  assert.equal(findNext("\u23f3 Queued: merge."), null);
});

test("an armed stretch ends and pauses when a stop has no Next, with or without a run dir", () => {
  assert.equal(run({ message: "All done.", state: { ...ARMED, run: "/r", gen: 3 } }).end, "finished");
  const first = run({ message: "All done.", state: { ...ARMED, count: 1 }, stopHookActive: true });
  assert.equal(first.end, "finished");
  assert.deepEqual([first.state.armed, first.state.count], [true, 0]);
});

test("an armed human turn that ran nothing and ends with no Next ends nothing: the pane stays armed and quiet", () => {
  const out = run({ message: "All done.", state: ARMED, stopHookActive: false });
  assert.deepEqual([out.verdict, out.end], [null, null]);
  assert.equal(out.state?.armed ?? true, true);
  assert.deepEqual(run({ ...FIRST_STOP, message: "Nothing left.", state: { ...ARMED, notificationTurn: true } }), NONE);
});

const NOTIFIED = { ...ARMED, notificationTurn: true };
const FIRST_STOP = { stopHookActive: false };

test("a notification turn's first stop with no Next keeps an armed run while tasks are open or a Queued line waits", () => {
  const progress = "1 of 2 agents back.";
  const parked = { ...NOTIFIED, parked: [{ text: "Next: push main.", ts: 1 }] };
  assert.deepEqual(run({ ...FIRST_STOP, message: progress, state: { ...NOTIFIED, run: "/r", gen: 3 }, ...OPEN }), NONE);
  assert.deepEqual(run({ ...FIRST_STOP, message: progress, state: NOTIFIED, openTaskIds: () => null }), NONE);
  assert.deepEqual(run({ ...FIRST_STOP, message: `${progress}\n\u23f3 Queued: merge.`, state: NOTIFIED }), NONE);
  assert.deepEqual(run({ ...FIRST_STOP, message: progress, state: parked, ...OPEN }), NONE);
  assert.deepEqual(run({ ...FIRST_STOP, message: "", state: parked }), NONE);
  assert.deepEqual(run({ ...FIRST_STOP, message: progress, state: { ...FRESH, notificationTurn: true } }), NONE);
});

test("a notification turn with no Next, no Queued line and tasks known closed ends the stretch finished", () => {
  const out = run({ ...FIRST_STOP, message: "Both agents back; nothing left.", state: { ...NOTIFIED, run: "/r", gen: 3, count: 2 } });
  assert.deepEqual([out.verdict, out.end, out.state.armed, out.state.count], [null, "finished", true, 0]);
});

test("a notification turn that ends with a Next fires as usual", () => {
  const r = run({ ...FIRST_STOP, state: { ...NOTIFIED, run: "/r", gen: 3 } });
  assert.match(r.verdict.reason, /run this Next now/);
  assert.equal(r.state.count, 1);
});

test("a notification turn whose Next fired still ends the run when the continuation has no Next", () => {
  const fired = run({ ...FIRST_STOP, state: { ...NOTIFIED, run: "/r", gen: 3 } });
  assert.equal(run({ message: "All done.", state: fired.state }).end, "finished");
  const parked = { ...NOTIFIED, parked: [{ text: "Next: push main.", ts: 1 }] };
  assert.equal(run({ message: "All done.", state: parked }).end, "parked");
  assert.equal(run({ message: "", state: parked }).end, "parked");
});

test("a notification turn keeps the chain: max_chain and parked dedup get no fresh budget", () => {
  const spent = { ...NOTIFIED, count: 3, lastNext: "Next: old", run: "/r", gen: 4 };
  assert.equal(run({ ...FIRST_STOP, state: spent, message: "Next: another step." }).end, "cap");
  const counting = run({ ...FIRST_STOP, state: { ...NOTIFIED, count: 1, lastNext: "Next: old" } });
  assert.equal(counting.state.count, 2);
  const parkedOnce = run({ ...FIRST_STOP, state: NOTIFIED, message: "Next: push main." });
  assert.equal(parkedOnce.state.parked.length, 1);
  const again = run({ ...FIRST_STOP, state: { ...parkedOnce.state, lastNext: null }, message: "Next: push main." });
  assert.equal(again.end, "parked");
});

test("a human turn with no Next still ends an armed run", () => {
  assert.equal(run({ message: "All done.", state: { ...ARMED, run: "/r", gen: 3 } }).end, "finished");
  assert.equal(run({ message: "All done.", state: { ...ARMED, parked: [{ text: "Next: push main.", ts: 1 }] } }).end, "parked");
  assert.equal(run({ ...FIRST_STOP, message: "All done.", state: { ...ARMED, run: "/r", gen: 3 } }).end, "finished");
});

test("real run: the arm hook records the turn's origin and the Stop hook honours it", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-n" };
  const notification = "<task-notification>\n<status>completed</status>\n</task-notification>";
  const stop = (message) => hook(s, { last_assistant_message: message, stop_hook_active: false, transcript_path: s.base }, pane);
  assert.equal(armHook(s, "go auto-torch", pane).systemMessage, "auto-torch armed");
  const file = join(s.cfg, "engram-autofire", readdirSync(join(s.cfg, "engram-autofire"))[0]);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), run: join(s.base, "run"), gen: 3 }));
  armHook(s, notification, pane);
  assert.equal(stateOf(s).notificationTurn, true);
  stop("1 of 2 agents back.");
  assert.equal(stateOf(s).armed, true);
  stop("2 of 2 agents back.\n\n\u23f3 Queued: merge.");
  assert.equal(stateOf(s).armed, true);
  armHook(s, `${notification}\nstatus?`, pane);
  assert.deepEqual([stateOf(s).armed, stateOf(s).notificationTurn], [true, false]);
  armHook(s, `${notification}\nauto torch off`, pane);
  assert.deepEqual([stateOf(s).armed, stateOf(s).notificationTurn], [false, false]);
});

test("max_chain ends an armed run with a cap reason and pauses; an unarmed chain just stops", () => {
  const spent = { ...ARMED, count: 3, lastNext: "Next: old", run: "/r", gen: 4 };
  const r = run({ state: spent });
  assert.equal(r.verdict, null);
  assert.equal(r.end, "cap");
  assert.deepEqual([r.state.armed, r.state.run, r.state.gen, r.state.count], [true, null, 1, 0]);
  assert.equal(run({ state: { ...spent, armed: false } }).end, null);
});

test("a notification turn after a pause is idle: it fires nothing, and only a human turn resumes the chain", () => {
  const capped = run({ state: { ...ARMED, count: 3, lastNext: "Next: old", run: "/r", gen: 4 } });
  assert.equal(capped.end, "cap");
  assert.equal(capped.state.paused, true);
  const notified = { ...capped.state, notificationTurn: true };
  assert.deepEqual(run({ ...FIRST_STOP, state: notified, message: "Agent finished; nothing left." }), NONE);
  assert.deepEqual(run({ ...FIRST_STOP, state: notified, message: "Next: another step." }), NONE);
  const human = run({ ...FIRST_STOP, state: capped.state, message: "Next: another step." });
  assert.match(human.verdict.reason, /run this Next now/);
  assert.deepEqual([human.state.paused, human.state.count], [false, 1]);
});

test("the parked Next coming back on the next human turn is idle and silent; a different Next fires", () => {
  const parked = run({ message: "Next: push main.", state: ARMED });
  const closed = run({ message: "Next: push main.", state: parked.state });
  assert.deepEqual([closed.end, closed.state.paused], ["parked", true]);
  const again = run({ ...FIRST_STOP, message: "Still waiting.\n\nNext: push main.", state: closed.state });
  assert.deepEqual([again.verdict, again.end], [null, null]);
  assert.equal("notice" in again, false);
  const other = run({ ...FIRST_STOP, message: "Next: run the tests.", state: again.state ?? closed.state });
  assert.match(other.verdict.reason, /run this Next now/);
  assert.equal(other.state.pausedOn, null);
});

test("a stretch that finishes after inline steps pauses without a desktop notice", () => {
  const finished = run({ message: "All done.", state: { ...ARMED, count: 1 } });
  assert.deepEqual([finished.end, finished.state.paused], ["finished", true]);
  const seen = [];
  assert.equal(endArmedRun({ state: { ...ARMED, count: 1 }, reason: "finished", max: 3, notifier: (m) => seen.push(m) }), null);
  assert.equal(endArmedRun({ state: { ...ARMED, count: 1 }, reason: "unfired", max: 3, notifier: (m) => seen.push(m) }), null);
  assert.deepEqual(seen, []);
  assert.match(endArmedRun({ state: { ...ARMED, count: 1 }, reason: "cap", max: 3, notifier: (m) => seen.push(m) }), /auto-torch paused after 1 generation: max_chain \(3\) reached/);
  assert.equal(seen.length, 1);
});

test("a run closed by parked, finished, or cap pauses the pane: still armed, chain count fresh", () => {
  const parked = run({ message: "Next: push main.", state: { ...ARMED, run: "/r", gen: 2 } });
  const closedByPark = run({ message: "", state: parked.state });
  const finished = run({ message: "All done.", state: { ...ARMED, run: "/r", gen: 3 } });
  const capped = run({ state: { ...ARMED, count: 3, lastNext: "Next: old", run: "/r", gen: 4 } });
  for (const [r, end] of [[closedByPark, "parked"], [finished, "finished"], [capped, "cap"]]) {
    assert.equal(r.end, end);
    assert.deepEqual([r.state.armed, r.state.run, r.state.gen, r.state.parked, r.state.count], [true, null, 1, [], 0], end);
  }
});

test("after a park the pane stays armed: the answer turn's runnable Next fires without re-arming", () => {
  const parked = run({ message: "Next: push main.", state: ARMED });
  const closed = run({ message: "Next: push main.", state: parked.state });
  assert.equal(closed.end, "parked");
  assert.equal(closed.state.armed, true);
  const inline = run({ ...FIRST_STOP, message: "Pushed.\n\nNext: run the tests.", state: closed.state });
  assert.equal(inline.verdict.decision, "block");
  assert.match(inline.verdict.reason, /run this Next now/);
  assert.equal(inline.state.count, 1);
  assert.match(run({ ...FIRST_STOP, message: TORCH, state: closed.state }).verdict.reason, /torch:torch/);
});

test("a STOP in the armed run closes it, disarms, and blocks nothing, torch or inline, now or at the next stop", () => {
  for (const message of [TORCH, PLAIN]) {
    const r = run({ message, state: { ...ARMED, run: "/r" }, stopped: true });
    assert.equal(r.verdict, null);
    assert.equal(r.end, "stop");
    assert.deepEqual([r.state.armed, r.state.run], [false, null]);
    assert.equal(run({ message, state: r.state, stopHookActive: false }).verdict, null);
  }
});

test("a handoff go session keeps the armed run, the count, and the arm", () => {
  const afterHandoff = { ...ARMED, run: "/r", gen: 2, count: 2, lastNext: "Next: old", handoff: true };
  const r = run({ state: afterHandoff, stopHookActive: false, message: "Next: next step" });
  assert.deepEqual([r.state.armed, r.state.run, r.state.gen, r.state.count], [true, "/r", 2, 3]);
});

const FAKE_WSH = "#!/bin/bash\nexit 0\n";

function scaffold() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engram-autofire-")));
  const cfg = join(base, "cfg");
  const proj = join(base, "proj");
  const bin = join(base, "bin");
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "wsh"), FAKE_WSH);
  chmodSync(join(bin, "wsh"), 0o755);
  writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ autofire: SAM }));
  return { base, cfg, proj, bin };
}

function hookEnv(s, extra = {}) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: s.cfg, PATH: `${s.bin}:${process.env.PATH}`, ...extra };
  for (const v of ["ENGRAM_CHAIN_RUN", "ENGRAM_AUTOFIRE", "TMUX", "TMUX_PANE", "TERM_SESSION_ID", "ITERM_SESSION_ID", "WAVETERM_BLOCKID", "ENGRAM_PANE_SESSION"]) delete env[v];
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v;
  return env;
}

function hook(s, input, extra = {}) {
  const env = hookEnv(s, extra);
  const r = spawnSync("node", [HOOK], { cwd: s.proj, input: JSON.stringify({ cwd: s.proj, session_id: "s1", ...input }), env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

function armHook(s, prompt, extra = {}, input = {}) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: s.cfg, PATH: `${s.bin}:${process.env.PATH}` };
  for (const v of ["ENGRAM_CHAIN_RUN", "ENGRAM_AUTOFIRE", "TMUX", "TMUX_PANE", "TERM_SESSION_ID", "ITERM_SESSION_ID", "WAVETERM_BLOCKID", "ENGRAM_PANE_SESSION"]) delete env[v];
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v;
  const r = spawnSync("node", [ARM_HOOK], { cwd: s.proj, input: JSON.stringify({ cwd: s.proj, session_id: "s1", prompt, ...input }), env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

const stateOf = (s) => {
  const dir = join(s.cfg, "engram-autofire");
  return JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), "utf8"));
};

function transcript(s, tokens, cwd) {
  const path = join(s.base, "t.jsonl");
  writeFileSync(path, JSON.stringify({ type: "assistant", cwd, message: { model: "m", usage: { input_tokens: tokens }, content: [] } }) + "\n");
  return path;
}

test("real run: inline case blocks once, dedupes, and persists chain state in the config dir", () => {
  const s = scaffold();
  const input = { last_assistant_message: PLAIN, transcript_path: transcript(s, 5000) };
  const pane = { WAVETERM_BLOCKID: "blk-5" };
  armHook(s, "auto torch", pane);
  const first = hook(s, input, pane);
  assert.equal(first.decision, "block");
  assert.match(first.reason, /inline/);
  assert.deepEqual(hook(s, { ...input, stop_hook_active: true }, pane), { systemMessage: "auto-torch paused after 1 generation: waiting on you: run the migration tests." });
  const files = readdirSync(join(s.cfg, "engram-autofire"));
  assert.equal(files.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(s.cfg, "engram-autofire", files[0]), "utf8")), { ...FRESH, version: 2, session: "s1", policySession: "s1", armed: true, paused: true, pausedOn: "run the migration tests" });
});

test("real run: a Stop that leaves pane state as it reads writes no state file", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-nowrite" };
  assert.equal(hook(s, { last_assistant_message: "Done.", stop_hook_active: false }, pane), null);
  assert.equal(existsSync(join(s.cfg, "engram-autofire")), false);
});

test("real run: a plain Next on an unreadable transcript is torched in an armed Wave pane, never held", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-unreadable" };
  armHook(s, "auto torch", pane);
  const out = hook(s, { last_assistant_message: PLAIN, transcript_path: s.base }, pane);
  assert.match(out.reason, /torch:torch/);
  assert.equal(stateOf(s).heldTorch, null);
});

test("real run: a readable transcript with no usage line counts as below the cut", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-nousage" };
  armHook(s, "auto torch", pane);
  const path = join(s.base, "nousage.jsonl");
  writeFileSync(path, JSON.stringify({ type: "user", message: { content: "hi" } }) + "\n");
  assert.match(hook(s, { last_assistant_message: PLAIN, transcript_path: path }, pane).reason, /inline/);
});

test("real run: chain count is keyed by pane so it survives a new session id, and a no-Next stop resets it", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-9" };
  const t = transcript(s, 5000);
  armHook(s, "auto torch", pane);
  hook(s, { session_id: "a", last_assistant_message: "Next: one", transcript_path: t }, pane);
  hook(s, { session_id: "b", stop_hook_active: true, last_assistant_message: "Next: two", transcript_path: t }, pane);
  const dir = join(s.cfg, "engram-autofire");
  const file = join(dir, readdirSync(dir)[0]);
  assert.equal(readdirSync(dir).length, 1);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).count, 2);
  hook(s, { session_id: "c", last_assistant_message: "Finished.", transcript_path: t }, pane);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ...FRESH, version: 2, session: "s1", policySession: "b", armed: true, paused: true });
});

test("real run: after ordinary human turns the chain count resets, so autofire keeps working", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-7" };
  const t = transcript(s, 5000);
  armHook(s, "auto torch", pane);
  for (let i = 0; i < 6; i++) {
    const out = hook(s, { last_assistant_message: `Next: step ${i}`, transcript_path: t }, pane);
    assert.equal(out?.decision, "block", `human turn ${i}`);
  }
});

test("real run: a torch handoff keeps the count into the go session, then a human turn resets it", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-8" };
  const t = transcript(s, 5000);
  const dir = join(s.cfg, "engram-autofire");
  armHook(s, "auto torch", pane);
  hook(s, { last_assistant_message: TORCH, transcript_path: t }, { ...pane, WAVETERM_BLOCKID: "blk-8" });
  const file = join(dir, readdirSync(dir)[0]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ...ARMED, version: 2, session: "s1", count: 1, lastNext: "Next 🔦 (migrate): run the migration tests.", handoff: true });
  hook(s, { last_assistant_message: "Next: go step", transcript_path: t }, pane);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ...ARMED, version: 2, session: "s1", count: 2, lastNext: "Next: go step" });
  hook(s, { last_assistant_message: "Next: human step", transcript_path: t }, pane);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).count, 1);
});

test("real run: torch case in Wave with a working wsh blocks once armed; disarmed or outside Wave it allows", () => {
  const s = scaffold();
  const input = { last_assistant_message: TORCH, transcript_path: transcript(s, 5000) };
  const pane = { WAVETERM_BLOCKID: "blk-1" };
  assert.equal(hook(s, input, pane), null);
  assert.equal(armHook(s, "auto torch", pane).systemMessage, "auto-torch armed");
  assert.equal(armHook(s, "turn auto torch off", pane).systemMessage, "auto-torch off");
  assert.equal(hook(s, input, pane), null);
  assert.equal(armHook(s, "go auto-torch", pane).systemMessage, "auto-torch armed");
  assert.equal(hook(s, input), null);
  assert.match(hook(s, input, pane).reason, /torch:torch/);
});

test("real run: a held torch notifies as torch, then badges, both on the pane block through the resolved wsh", async () => {
  const s = scaffold();
  const log = join(s.base, "wsh.log");
  writeFileSync(join(s.bin, "wsh"), `#!/bin/bash\nif [ "$1" = notify ] || [ "$1" = badge ]; then printf '%s\\n' "$*" >> "${log}"; fi\nexit 0\n`);
  const pane = { WAVETERM_BLOCKID: "blk-held" };
  armHook(s, "auto torch", pane);
  assert.deepEqual(hook(s, { last_assistant_message: TORCH, transcript_path: s.base }, pane), { systemMessage: HOLD_LINE });
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : []);
  for (let i = 0; i < 50 && calls().length < 2; i++) await new Promise((r) => setTimeout(r, 100));
  const [notified, badged, ...rest] = calls();
  assert.match(notified, /^notify auto-torch: holding .* -t torch -b blk-held$/);
  assert.equal(badged, "badge -b blk-held");
  assert.deepEqual(rest, []);
});

const HELD_TEXT = "Next 🔦 (migrate): run the migration tests.";

function heldNoticeScaffold(notifyMode) {
  const s = scaffold();
  const at = (name) => join(s.base, name);
  const log = at("wsh.log");
  writeFileSync(join(s.bin, "wsh"), [
    "#!/bin/bash",
    `printf '%s\\n' "$*" >> "${log}"`,
    `if [ "$1" = sendinput ] && [ -e "${at("probe-block")}" ]; then : > "${at("probing")}"; while [ ! -e "${at("probe-release")}" ]; do sleep 0.02; done; fi`,
    'if [ "$1" = notify ]; then',
    `  if [ "${notifyMode}" = hold ]; then while [ ! -e "${at("release")}" ]; do sleep 0.02; done; fi`,
    `  [ "${notifyMode}" = fail ] && exit 1`,
    "fi",
    "exit 0",
    "",
  ].join("\n"));
  const pane = { WAVETERM_BLOCKID: "blk-held" };
  armHook(s, "auto torch", pane);
  const input = (active, message, transcriptPath = s.base) => ({ last_assistant_message: message, transcript_path: transcriptPath, stop_hook_active: active });
  const stop = (active, message = TORCH, transcriptPath) => hook(s, input(active, message, transcriptPath), pane);
  const stopAsync = (active, message = TORCH) => new Promise((resolve) => {
    const child = spawn("node", [HOOK], { cwd: s.proj, env: hookEnv(s, pane) });
    let stdout = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.on("close", (status) => resolve({ status, stdout }));
    child.stdin.end(JSON.stringify({ cwd: s.proj, session_id: "s1", ...input(active, message) }));
  });
  const calls = (verb) => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n").filter((l) => l.startsWith(verb)) : []);
  const until = async (condition) => {
    for (let i = 0; i < 100 && !condition(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(condition());
  };
  const withConfigDir = (read) => {
    const previous = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = s.cfg;
    try {
      const { ENGRAM_PANE_SESSION: _inherited, ...env } = process.env;
      return read(statePath({ ...env, ...pane }, "s1"));
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
    }
  };
  const paneState = () => withConfigDir(readState);
  const notice = () => withConfigDir((path) => {
    try { return JSON.parse(readFileSync(path.replace(/\.json$/, ".notice.json"), "utf8")); } catch { return null; }
  });
  const touch = (name) => writeFileSync(at(name), "");
  return { stop, stopAsync, calls, until, paneState, notice, touch, disarm: () => armHook(s, "auto torch off", pane), has: (name) => existsSync(at(name)), readableTranscript: () => transcript(s, 1000) };
}

test("real run: a failed notify leaves the held torch un-noticed, so the next Stop sends the notice again", async () => {
  const { stop, calls, until, paneState, notice } = heldNoticeScaffold("fail");
  assert.deepEqual(stop(false), { systemMessage: HOLD_LINE });
  await until(() => calls("notify").length === 1);
  assert.equal(paneState().heldTorch, HELD_TEXT);
  await until(() => notice() === null);
  assert.equal(paneState().heldNoticed, null);
  assert.deepEqual(stop(true), { systemMessage: HOLD_LINE });
  await until(() => calls("notify").length === 2);
  assert.deepEqual(calls("badge"), []);
});

test("real run: a successful notify marks the held torch noticed and badges, so the next Stop is silent", async () => {
  const { stop, calls, until, notice } = heldNoticeScaffold("ok");
  assert.deepEqual(stop(false), { systemMessage: HOLD_LINE });
  await until(() => calls("badge").length === 1);
  assert.deepEqual([notice().text, notice().noticed], [HELD_TEXT, true]);
  assert.equal(stop(true), null);
  assert.equal(calls("notify").length, 1);
  assert.equal(notice().noticed, true);
});

test("real run: a Stop that overlaps a slow notify does not send a second notice, and the first one still marks it noticed", async () => {
  const { stop, calls, until, notice, touch } = heldNoticeScaffold("hold");
  assert.deepEqual(stop(false), { systemMessage: HOLD_LINE });
  await until(() => calls("notify").length === 1);
  assert.equal(stop(true), null);
  touch("release");
  await until(() => calls("badge").length === 1);
  assert.equal(notice().noticed, true);
  assert.equal(calls("notify").length, 1);
});

test("real run: a notify that finishes after the held torch was cleared marks nothing", async () => {
  const { stop, calls, until, paneState, notice, touch, disarm } = heldNoticeScaffold("hold");
  assert.deepEqual(stop(false), { systemMessage: HOLD_LINE });
  await until(() => calls("notify").length === 1);
  assert.equal(disarm().systemMessage, "auto-torch off");
  assert.equal(stop(false, "Done."), null);
  touch("release");
  await until(() => calls("badge").length === 1);
  assert.deepEqual([paneState().heldTorch, paneState().heldNoticed, notice()], [null, null, null]);
});

test("real run: a hold cleared by a different Next and re-held with the same text inside the claim window sends a fresh notice", async () => {
  const { stop, calls, until, notice, touch, readableTranscript } = heldNoticeScaffold("hold");
  assert.deepEqual(stop(false), { systemMessage: HOLD_LINE });
  await until(() => calls("notify").length === 1);
  assert.match(stop(true, "Done.\n\nNext: something else.", readableTranscript()).reason, /something else/);
  assert.equal(notice(), null);
  assert.deepEqual(stop(true), { systemMessage: HOLD_LINE });
  await until(() => calls("notify").length === 2);
  touch("release");
  await until(() => notice()?.noticed === true);
});

test("real run: a notifier that settles while a Stop is mid-flight loses neither the Stop's state write nor the noticed result", async () => {
  const { stop, stopAsync, calls, until, paneState, notice, touch, has } = heldNoticeScaffold("hold");
  assert.deepEqual(stop(false), { systemMessage: HOLD_LINE });
  await until(() => calls("notify").length === 1);
  touch("probe-block");
  const midFlight = stopAsync(true);
  await until(() => has("probing"));
  touch("release");
  await until(() => notice()?.noticed === true);
  touch("probe-release");
  assert.equal((await midFlight).status, 0);
  assert.deepEqual([paneState().heldTorch, paneState().heldNoticed], [HELD_TEXT, null]);
  assert.equal(notice().noticed, true);
  assert.equal(calls("notify").length, 1);
});

test("real run: a held torch dropped at max_chain with no run open sends one notice and writes no held-notice record", async () => {
  const s = scaffold();
  const log = join(s.base, "wsh.log");
  writeFileSync(join(s.bin, "wsh"), `#!/bin/bash\nif [ "$1" = notify ] || [ "$1" = badge ]; then printf '%s\\n' "$*" >> "${log}"; fi\nexit 0\n`);
  const pane = { WAVETERM_BLOCKID: "blk-cap-drop" };
  armHook(s, "auto torch", pane);
  const dir = join(s.cfg, "engram-autofire");
  const file = join(dir, readdirSync(dir)[0]);
  writeFileSync(file, JSON.stringify({ ...HELD, version: 2, count: 1000, session: "s1" }));
  writeFileSync(file.replace(/\.json$/, ".notice.json"), JSON.stringify({ text: HELD_TEXT, id: "stale", at: 0, noticed: true }));
  assert.deepEqual(hook(s, { last_assistant_message: "Done.", transcript_path: transcript(s, 1000), stop_hook_active: true }, pane), { systemMessage: `auto-torch: dropped held "${HELD_TEXT}": max_chain (10) reached; auto-torch paused.` });
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : []);
  for (let i = 0; i < 50 && calls().length < 2; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(calls(), [`notify auto-torch: dropped held "${HELD_TEXT}": max_chain (10) reached; auto-torch paused. -t torch -b blk-cap-drop`, "badge -b blk-cap-drop"]);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).heldTorch, null);
  assert.equal(existsSync(file.replace(/\.json$/, ".notice.json")), false);
});

test("real run: a pending auto torch for the pane skips the hook", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-2" };
  const pend = spawnSync(TORCH_BIN, ["--pend", "--auto"], {
    cwd: s.proj, input: "# t\n## Next\nSay hi.\n", encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: s.cfg, PATH: `${s.bin}:${process.env.PATH}`, ...pane, TMUX: "" },
  });
  assert.equal(pend.status, 0, pend.stderr);
  assert.equal(hook(s, { last_assistant_message: PLAIN, transcript_path: transcript(s, 5000) }, pane), null);
});

test("real run: a pending auto torch is seen after the session left its start folder", () => {
  const s = scaffold();
  const pane = { WAVETERM_BLOCKID: "blk-left" };
  const elsewhere = join(s.base, "elsewhere");
  mkdirSync(join(elsewhere, ".git"), { recursive: true });
  armHook(s, "auto torch", pane);
  const pend = spawnSync(TORCH_BIN, ["--pend", "--auto"], { cwd: s.proj, input: "# t\n## Next\nSay hi.\n", encoding: "utf8", env: hookEnv(s, pane) });
  assert.equal(pend.status, 0, pend.stderr);
  assert.equal(hook(s, { cwd: elsewhere, last_assistant_message: PLAIN, transcript_path: transcript(s, 5000, s.proj) }, pane), null);
});

test("real run: malformed stdin allows the stop", () => {
  const cfg = mkdtempSync(join(tmpdir(), "engram-autofire-bad-"));
  const r = spawnSync("node", [HOOK], { input: "not json", encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: cfg } });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(JSON.parse(readFileSync(join(cfg, "engram-autofire-log", "decisions.jsonl"), "utf8").trim()).decision, "error");
});

test("pane state keeps a held torch through readState and drops anything that is not text", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-held-state-"));
  const path = join(dir, "s.json");
  writeFileSync(path, JSON.stringify({ armed: true, heldTorch: "Next 🔦 x: y" }));
  assert.equal(readState(path).heldTorch, "Next 🔦 x: y");
  writeFileSync(path, JSON.stringify({ armed: true, heldTorch: 5 }));
  assert.equal(readState(path).heldTorch, null);
  assert.equal(readState(join(dir, "missing.json")).heldTorch, null);
  writeFileSync(path, JSON.stringify({ armed: true, heldNoticed: "Next 🔦 x: y" }));
  assert.equal(readState(path).heldNoticed, "Next 🔦 x: y");
  writeFileSync(path, JSON.stringify({ armed: true, heldNoticed: true }));
  assert.equal(readState(path).heldNoticed, null);
  assert.equal(readState(join(dir, "missing.json")).heldNoticed, null);
});

test("once runs its read lazily and a single time, null results included", () => {
  let calls = 0;
  const read = once(() => { calls++; return null; });
  assert.equal(calls, 0);
  assert.equal(read(), null);
  assert.equal(read(), null);
  assert.equal(calls, 1);
});

test("a held torch firing with tasks closed reads the transcript and pane once across decide()'s canTorch probe and main()'s pane read", () => {
  let idReads = 0;
  let paneReads = 0;
  let probes = 0;
  const reads = stopReads({ readIds: () => { idReads++; return []; }, readPane: () => { paneReads++; return "/bin/wsh"; } });
  const canTorch = () => { probes++; return reads.canTorch(); };
  assert.equal(idReads + paneReads, 0);
  const held = { ...ARMED, heldTorch: "Next 🔦 (migrate): run the migration tests." };
  const out = run({ message: "Done.", state: held, canTorch, tasksOpen: reads.tasksOpen, openTaskIds: reads.openTaskIds });
  assert.match(out.verdict.reason, /torch:torch/);
  assert.equal(probes, 1);
  assert.equal(paneReads, 1);
  assert.equal(reads.pane(), "/bin/wsh");
  assert.equal(reads.canTorch(), true);
  assert.equal(paneReads, 1);
  assert.equal(reads.tasksOpen(), false);
  assert.deepEqual(reads.openTaskIds(), []);
  assert.equal(idReads, 1);
});

test("a held torch with open tasks keeps holding, and tasksOpen agrees with openTaskIds on a non-empty list", () => {
  let idReads = 0;
  const reads = stopReads({ readIds: () => { idReads++; return ["a"]; }, readPane: () => "/bin/wsh" });
  const held = { ...ARMED, heldTorch: "Next 🔦 (migrate): run the migration tests." };
  const out = run({ message: "Done.", state: held, canTorch: reads.canTorch, tasksOpen: reads.tasksOpen, openTaskIds: reads.openTaskIds });
  assert.equal(out.verdict, null);
  assert.equal(reads.tasksOpen(), true);
  assert.deepEqual(reads.openTaskIds(), ["a"]);
  assert.equal(idReads, 1);
});

test("an unreadable transcript counts as open tasks and no wsh means no torch", () => {
  const reads = stopReads({ readIds: () => null, readPane: () => null });
  assert.equal(reads.tasksOpen(), true);
  assert.equal(reads.canTorch(), false);
});

test("an unarmed pane drops its held torch, and a later re-arm with no Next fires nothing", () => {
  const unarmed = { ...HELD, armed: false, heldNoticed: HELD.heldTorch };
  const { verdict, state } = run({ message: TORCH, state: unarmed, stopHookActive: true, ...OPEN });
  assert.equal(verdict, null);
  assert.deepEqual([state.heldTorch, state.heldNoticed], [null, null]);
  const rearmed = run({ message: "Done.", state: { ...state, armed: true }, stopHookActive: true });
  assert.deepEqual(rearmed.verdict, null);
});

test("a handoff claim drops a held torch the pane still carried, so a later no-Next Stop fires nothing", () => {
  const configDir = mkdtempSync(join(tmpdir(), "engram-claim-"));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = configDir;
  try {
    const env = { WAVETERM_BLOCKID: "blk-claim" };
    writeState(statePath(env, "s1"), { ...HELD, armed: false, heldNoticed: HELD.heldTorch });
    claimHandoff({ env, sessionId: "s2", cwd: configDir, rec: { run: null, gen: 2 } });
    const claimed = readState(statePath(env, "s2"));
    assert.deepEqual([claimed.armed, claimed.heldTorch, claimed.heldNoticed], [true, null, null]);
    assert.equal(run({ message: "Done.", state: claimed, stopHookActive: true }).verdict, null);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
  }
});

test("torch_requires_arm false: an unarmed pane keeps its held torch and notices it only once", () => {
  const cfg = { ...CFG, torch_requires_arm: false };
  const first = run({ message: TORCH, state: FRESH, cfg, ...OPEN });
  assert.equal(first.state.heldTorch, "Next 🔦 (migrate): run the migration tests.");
  assert.ok(first.notice);
  const second = run({ message: TORCH, state: first.state, cfg, ...OPEN });
  assert.equal("notice" in second, false);
  assert.equal((second.state ?? first.state).heldTorch, first.state.heldTorch);
});

test("a notify worker spawned with the old { wsh, block } job shape notifies then badges like the pane shape", () => {
  const runWorker = (shape) => {
    const s = scaffold();
    const log = join(s.base, "wsh.log");
    const wsh = join(s.bin, "wsh");
    writeFileSync(wsh, `#!/bin/bash\nif [ "$1" = notify ] || [ "$1" = badge ]; then printf '%s\\n' "$*" >> "${log}"; fi\nexit 0\n`);
    const handle = shape === "old" ? { wsh, block: "blk-old" } : { pane: { wsh, block: "blk-old" } };
    const job = { ...handle, notice: "held torch", noticePath: join(s.base, "notice.json"), id: "n1" };
    const r = spawnSync("node", [HOOK, "notify", JSON.stringify(job)], { cwd: s.proj, env: hookEnv(s), encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
  };
  const viaPane = runWorker("pane");
  assert.deepEqual(viaPane, ["notify held torch -t torch -b blk-old", "badge -b blk-old"]);
  assert.deepEqual(runWorker("old"), viaPane);
});

const FIRST_NEXT = 'Done.\n\nNext: build the rule with that "assigned to me" condition included.';
const REWORDED_PARKING = 'Declined: out of scope.\n\nNext: build the rule with the "assigned to me" filter applied, on a branch with no deploy.';
const REWORDED_PLAIN = 'Declined: out of scope.\n\nNext: build the rule with the "assigned to me" filter applied, on a local branch.';

test("a re-entry whose reworded Next parks is not blocked again: recorded parked and the run ends", () => {
  const first = run({ message: FIRST_NEXT, state: { ...ARMED, run: "/r" }, stopHookActive: false });
  assert.match(first.verdict.reason, /run this Next now, inline/);
  const second = run({ message: REWORDED_PARKING, state: first.state });
  assert.equal(second.verdict, null);
  assert.equal(second.end, "parked");
  assert.deepEqual(second.endState.parked.map((p) => p.text), [findNext(REWORDED_PARKING).text]);
  assert.deepEqual([second.state.run, second.state.parked], [null, []]);
});

test("a first stop of a human turn that parks still blocks with the park reason", () => {
  const { verdict, state } = run({ message: REWORDED_PARKING, state: ARMED, stopHookActive: false });
  assert.match(verdict.reason, /do NOT run it/);
  assert.equal(state.parked.length, 1);
});

test("a re-entry with no tool calls since the block allows the stop on a reworded non-parking Next and records it parked", () => {
  const first = run({ message: FIRST_NEXT, state: { ...ARMED, run: "/r" }, stopHookActive: false });
  const second = run({ message: REWORDED_PLAIN, state: first.state, madeNoToolCalls: () => true });
  assert.equal(second.verdict, null);
  assert.equal(second.end, "parked");
  assert.deepEqual(second.endState.parked.map((p) => p.text), [findNext(REWORDED_PLAIN).text]);
});

test("a re-entry where tool calls happened still fires a new non-parking Next inline", () => {
  const first = run({ message: FIRST_NEXT, state: { ...ARMED, run: "/r" }, stopHookActive: false });
  const second = run({ message: REWORDED_PLAIN, state: first.state, madeNoToolCalls: () => false });
  assert.match(second.verdict.reason, /run this Next now, inline/);
  assert.equal(second.end, null);
});

test("the no-tool-call check is not read on a first stop or when the Next parks on a re-entry", () => {
  const boom = () => { throw new Error("read"); };
  const first = run({ message: FIRST_NEXT, state: ARMED, stopHookActive: false, madeNoToolCalls: boom });
  assert.equal(first.verdict.decision, "block");
  assert.equal(run({ message: REWORDED_PARKING, state: first.state, madeNoToolCalls: boom }).verdict, null);
});

test("a no-tool-call re-entry on an unarmed pane stays idle", () => {
  const cfg = { ...CFG, inline_requires_arm: false };
  const first = run({ message: FIRST_NEXT, state: FRESH, cfg, stopHookActive: false });
  const second = run({ message: REWORDED_PLAIN, state: first.state, cfg, madeNoToolCalls: () => true });
  assert.deepEqual([second.verdict, second.end], [null, null]);
});

const BLOCK_ENTRY = JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: "Stop hook feedback:\nNext auto-fire: run this Next now, inline, in this session (no torch).\nNext: build it." } });
const toolUse = (over = {}) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "x" }, { type: "tool_use", id: "t", name: "Bash", input: {} }] }, ...over });
const textOnly = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Declined." }] } });

test("noToolCallsSinceBlock: true only when no assistant tool_use follows the last auto-fire block", () => {
  assert.equal(noToolCallsSinceBlock([toolUse(), BLOCK_ENTRY, textOnly].join("\n")), true);
  assert.equal(noToolCallsSinceBlock([BLOCK_ENTRY, toolUse(), textOnly].join("\n")), false);
  assert.equal(noToolCallsSinceBlock([BLOCK_ENTRY, toolUse(), BLOCK_ENTRY, textOnly].join("\n")), true);
  assert.equal(noToolCallsSinceBlock([BLOCK_ENTRY, toolUse({ isSidechain: true }), textOnly].join("\n")), true);
});

test("noToolCallsSinceBlock: no block entry, unparseable lines, and an unreadable file all count as work done", () => {
  assert.equal(noToolCallsSinceBlock([textOnly, "not json {\"tool_use\"", textOnly].join("\n")), false);
  assert.equal(noToolCallsSinceBlock(""), false);
  assert.equal(noToolCallsSinceBlockOfFile(join(tmpdir(), "engram-no-such-transcript.jsonl")), false);
  const dir = mkdtempSync(join(tmpdir(), "engram-nt-"));
  const file = join(dir, "t.jsonl");
  writeFileSync(file, [BLOCK_ENTRY, textOnly].join("\n"));
  assert.equal(noToolCallsSinceBlockOfFile(file), true);
});
