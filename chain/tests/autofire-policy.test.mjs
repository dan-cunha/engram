// The auto-fire policy that is configuration: the user's name, the arm phrases and the park word lists. Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { asksUserToCheck, decide, needsUser } from "../hooks/next-autofire.mjs";
import { decideArm } from "../hooks/auto-torch-arm.mjs";
import { policyOf } from "../hooks/autofire-patterns.mjs";
import { armedContext } from "../lib/autofire-vocabulary.mjs";
import { autofireConfig, AUTOFIRE_DEFAULTS } from "../lib/autotorch.mjs";
import { dashboardMessages, transcriptPath } from "../lib/chain-log.mjs";

const BASE_CFG = { enabled: true, max_chain: 3, pause_cut_tokens: 150_000, torch_requires_arm: true };
const SAM = { user_name: "Sam", user_subject_pronoun: "she", user_possessive_pronoun: "her" };
const FRESH = { count: 0, lastNext: null, handoff: false, armed: false, handoffPrompt: false, run: null, gen: 1, session: null, parked: [], notificationTurn: false, heldTorch: null, heldNoticed: null, paused: false, pausedOn: null };
const ARMED = { ...FRESH, armed: true, policySession: "s1" };

const verdictFor = ({ message, cfg, state = ARMED, tokens = 1000, stopHookActive = true }) =>
  decide({ message, env: {}, cfg, state, stopHookActive, tokens, sessionId: "s1", canTorch: () => true, pendingAuto: false }).verdict;

const RUN_MESSAGE = "Done.\n\nNext: run the migration tests.";
const TORCH_MESSAGE = "Done.\n\nNext 🔦 (migrate): run the migration tests.";
const PARK_MESSAGE = "Done.\n\nNext: push the branch.";
const VERIFY_MESSAGE = "Done.\n\nNext: Sam, check whether the button triggers the save.";

const TODAY_NEEDS_SAM =
  "Judge the `Next:` line the hook gives you. " +
  "If this Next needs Sam (a push, opening/merging/closing a PR or MR, a merge on the remote, a deploy, publishing a release, sending or posting to an external service or person, a deletion outside the repo or worktree, " +
  "a physical or credential step only she can do, or a choice in her domain: taste, scope expansion, money, someone else's work, or her requirements conflicting), do not run it. " +
  "Park that Next. Finish every other in-scope step that is unblocked and does not need Sam, skipping steps that depend on that Next. " +
  "Then make your last line the parked step as a plain `Next:` line, even if you parked other steps earlier, and list those other parked steps above it, one per line. " +
  "If nothing else is unblocked, reply with only that same step as a plain `Next:` line, word for word; never end the turn with no output. " +
  "Local work is not a reason to park: local merges and fast-forwards, deletes inside the repo, release builds, and deleting merged branches locally or on origin.";

test("configured as Sam, the armed context carries today's park policy byte for byte, once", () => {
  const armed = armedContext(policyOf({ ...BASE_CFG, ...SAM }));
  assert.equal(armed.split(TODAY_NEEDS_SAM).length, 2);
  assert.ok(armed.startsWith("Next auto-fire is armed in this pane."));
  assert.ok(armed.endsWith(`The arm carries across its own handoffs and is disarmed only when Sam says "auto torch off" or a fresh session starts; a parked, finished or capped stretch only pauses it, and only a human turn resumes it.`));
});

test("configured as Sam, every emitted reason is a short pointer to that policy", () => {
  const cfg = { ...BASE_CFG, ...SAM };
  assert.equal(verdictFor({ message: TORCH_MESSAGE, cfg }).reason, "Next auto-fire: run the torch:torch skill on this Next now, unless the auto-fire park policy says it needs Sam.\nNext 🔦 (migrate): run the migration tests.");
  assert.equal(verdictFor({ message: RUN_MESSAGE, cfg }).reason, "Next auto-fire: run this Next now, inline (no torch), unless the auto-fire park policy says it needs Sam.\nNext: run the migration tests.");
  assert.equal(
    verdictFor({ message: PARK_MESSAGE, cfg }).reason,
    "Next auto-fire: this Next needs Sam, so do NOT run it. Park it per the auto-fire park policy.\nNext: push the branch.",
  );
  assert.equal(
    verdictFor({ message: VERIFY_MESSAGE, cfg, state: ARMED, stopHookActive: false }).reason,
    "Next auto-fire: this Next asks Sam to check or verify something. Try it first: run the check yourself (headless run, screenshot, log) and report what you saw. " +
    "Only if it is a physical or credential step, leave it, batch it with everything else Sam must do, and list what to watch for first.",
  );
});

test("configured as Sam, a session that never received the policy gets it in full, once, after the pointer line", () => {
  const cfg = { ...BASE_CFG, ...SAM };
  const reason = verdictFor({ message: PARK_MESSAGE, cfg, state: { ...ARMED, policySession: null } }).reason;
  assert.equal(reason, `Next auto-fire: this Next needs Sam, so do NOT run it. Park it per the auto-fire park policy.\nNext: push the branch.\n\nThe auto-fire park policy applies to every Next auto-fire request in this session; later requests only point to it. Run a Next that does not need Sam without waiting for Sam's go. ${TODAY_NEEDS_SAM}`);
});

test("with no name configured, every emitted reason names the generic user, uses no personal pronouns and not a configured name", () => {
  const verifyMessage = "Done.\n\nNext: the user, check whether the button triggers the save.";
  const reasons = [
    verdictFor({ message: TORCH_MESSAGE, cfg: BASE_CFG }).reason,
    verdictFor({ message: RUN_MESSAGE, cfg: BASE_CFG }).reason,
    verdictFor({ message: PARK_MESSAGE, cfg: BASE_CFG }).reason,
    verdictFor({ message: verifyMessage, cfg: BASE_CFG, stopHookActive: false }).reason,
  ];
  for (const reason of reasons) {
    assert.match(reason, /the user/);
    assert.doesNotMatch(reason, /\b(he|him|his|she|her|hers)\b/i);
    assert.doesNotMatch(reason, new RegExp(SAM.user_name));
  }
  const armed = armedContext(policyOf(BASE_CFG));
  assert.match(armed, /If this Next needs the user \(a push.*only they can do, or a choice in their domain.*or their requirements conflicting\)/);
  assert.doesNotMatch(armed, /\b(he|him|his|she|her|hers)\b/i);
  assert.match(reasons[3], /asks the user to check or verify something/);
  assert.match(reasons[3], /everything else the user must do/);
});

test("the name in a block reason and in the armed context is whatever is configured", () => {
  const cfg = { ...BASE_CFG, user_name: "Alex", user_subject_pronoun: "she", user_possessive_pronoun: "her" };
  assert.match(verdictFor({ message: PARK_MESSAGE, cfg }).reason, /this Next needs Alex, so do NOT run it/);
  assert.match(armedContext(policyOf(cfg)), /does not need Alex, skipping/);
});

test("asksUserToCheck matches the configured name and you, and not the default or another name", () => {
  const check = (name, text) => asksUserToCheck(`Done.\n\nNext: ${text}`, name === undefined ? {} : { user_name: name });
  assert.equal(check("Sam", "Sam, check the build."), true);
  assert.equal(check("Sam", "can Sam please verify the build?"), true);
  assert.equal(check("Sam", "you test the build."), true);
  assert.equal(check("Sam", "Alex, check the build."), false);
  assert.equal(check(undefined, "the user, check the build."), true);
  assert.equal(check(undefined, "Alex, check the build."), false);
  assert.equal(check(undefined, "you test the build."), true);
  assert.equal(check("Alex Lee", "then Alex Lee to confirm the build."), true);
});

test("a regex-special name matches literally and cannot widen or break the pattern", () => {
  const check = (name, text) => asksUserToCheck(`Done.\n\nNext: ${text}`, { user_name: name });
  assert.equal(check("Dr. X+", "Dr. X+, check the build."), true);
  assert.equal(check("Dr. X+", "Dr! XX, check the build."), false);
  assert.equal(check(".*", "somebody, check the build."), false);
  assert.equal(check(".*", ".*, check the build."), true);
  assert.equal(check("(unclosed", "(unclosed, check the build."), true);
  assert.equal(check("a|b", "a, check the build."), false);
});

test("a configured arm phrase arms and its off phrases disarm; the defaults work when configured", () => {
  const cfg = { arm_phrases: ["auto torch", "auto-torch", "autotorch", "autopilot"] };
  const arm = (prompt, state = FRESH, over = cfg) => decideArm({ prompt, sessionId: "a", state, cfg: over });
  assert.equal(arm("autopilot").message, "auto-torch armed");
  assert.equal(arm("go autopilot").state.armed, true);
  assert.equal(arm("auto torch").state.armed, true);
  assert.equal(arm("AutoTorch").state.armed, true);
  for (const phrase of ["autopilot off", "turn autopilot off", "disable autopilot", "stop autopilot", "autopilot: disabled", "autopilot stop.", "auto torch off"]) {
    const off = arm(phrase, ARMED);
    assert.equal(off.state.armed, false, phrase);
    assert.equal(off.message, "auto-torch off", phrase);
  }
  assert.equal(arm("autopilot is great", ARMED).state.armed, true);
});

test("without arm_phrases in the config the default phrases still arm and disarm", () => {
  assert.equal(decideArm({ prompt: "auto torch", sessionId: "a", state: FRESH, cfg: {} }).state.armed, true);
  assert.equal(decideArm({ prompt: "turn auto-torch off", sessionId: "a", state: ARMED, cfg: {} }).state.armed, false);
  assert.equal(decideArm({ prompt: "autotorch stop!", sessionId: "a", state: ARMED, cfg: {} }).state.armed, false);
});

test("an arm phrase arms only when the first or last line of a prompt that is not a question is a bare command", () => {
  const armed = (prompt, cfg = {}) => decideArm({ prompt, sessionId: "a", state: FRESH, cfg }).state.armed;
  const mentions = [
    "auto torch still seems to be popping right back off, despite not truly having a real reason to, i think it just happened in the other session in ~/Claude.\n\ndive in, present fix options",
    "why does auto torch keep firing?", "the auto-torch hook parks too much", "is autotorch on?", "please auto torch this", "auto torch still fires",
    "auto torch: still popping back off, dive in", "auto torch, why does it keep firing?", "auto torch - it keeps disarming", "auto torch and auto next both fire twice",
    "auto torch then stopped working", "auto torch: finish the audit", "auto torch and proceed", "go, auto torch", "stop at the deploy step, auto torch",
    "look at the dashboard and auto-torch", "notes:\n- fix x\n- auto torch", "auto torch, not yet", "auto torch, no", "auto torch: don't, just fix it",
    "Auto torch\n\nwhy does this keep popping off?", "auto torch?", "fix the bug\nauto torch?", "is it ok to auto torch? yes, auto torch",
    "don't auto torch this one", "I don't want you to auto torch", "no more auto torch", "no auto torch", "stop auto torch", "do not ever auto torch",
    "what does auto torch do", "why doesn't auto torch work", "what happens when I say auto torch", "never autotorch", "how does auto next work?", "turn on \"auto torch\"",
  ];
  const commands = [
    "auto torch", "Auto torch.", "auto torch!", "  AutoTorch  ", "auto-torch", "auto torch on", "auto torch now", "auto torch please", "go auto torch", "ok auto torch",
    "okay auto torch", "yes auto torch", "please auto torch", "turn on auto torch", "enable auto-torch", "auto next on", "autonext", "auto torch, go", "auto torch, proceed.",
    "auto torch, continue", "auto torch, do it", "fix the bug.\nauto torch", "auto torch\nfix the bug", "fix the bug\nthen report\n\nauto torch\n",
  ];
  for (const prompt of mentions) assert.equal(armed(prompt), false, prompt);
  for (const prompt of commands) assert.equal(armed(prompt), true, prompt);
  assert.equal(armed("autopilot", { arm_phrases: ["autopilot"] }), true);
  assert.equal(armed("go engage   now", { arm_phrases: ["engage now"] }), true);
  assert.equal(armed("engage now still fires", { arm_phrases: ["engage now"] }), false);
});

test("a configured arm phrase obeys the same command rule", () => {
  const armed = (prompt) => decideArm({ prompt, sessionId: "a", state: FRESH, cfg: { arm_phrases: ["engage now"] } }).state.armed;
  for (const prompt of ["engage now", "go engage   now", "line one\nengage now"]) assert.equal(armed(prompt), true, prompt);
  for (const prompt of ["don't engage now", "what does engage now do", "does this have engage now?", "no engage now", "don't engage now, but engage now", "when you're done, engage now"]) assert.equal(armed(prompt), false, prompt);
});

test("a standing-go phrase anywhere in a prompt arms, a question about it or a bare continue does not", () => {
  const armed = (prompt) => decideArm({ prompt, sessionId: "a", state: FRESH, cfg: {} }).state.armed;
  for (const prompt of [
    "Finish the audit and keep going until you need me for the rest.",
    "Fix the bug, then continue until you need me. Report back after.",
    "Please DON'T   STOP unless you need me, thanks",
    "dont stop for me\nrun the tests",
    "Run it, don\u2019t wait for me while I'm out",
    "Why?\nUntil you need me for something, run the tests.",
    "Do not stop unless you need me.",
    "Please do not wait for me",
    "Run the tests.\n\nDo not stop for me",
    "Read foo.js and keep going until you need me",
    "No, keep going until you need me",
    "No problem, keep going until you need me",
  ]) assert.equal(armed(prompt), true, prompt);
  for (const prompt of [
    "Should I continue until you need me?",
    "Can you keep going until you need me, or should I check in first?",
    "continue",
    "keep going",
    "I will not wait for you; you can wait for me",
    "Don't continue until you need me; stop after step 1.",
    "I never said keep going until you need me.",
    "Do not keep going until you need me, just run it",
    'The README says "don\'t stop for me" arms it. Is that right?',
    'The README says "don\'t stop for me" arms it.',
    "The README says \u201Cdon\u2019t stop for me\u201D arms it.",
    "The phrase `keep going until you need me` arms it.",
    "```\nkeep going until you need me\n```\nrun the tests",
    "> keep going until you need me\nrun the tests",
    "Can you keep going until you need me on foo.js or check in?",
    "Can you keep going until you need me\nor should I check in?",
    "Keep going until you need me, run the tests.\nWhy does that arm it?",
  ]) assert.equal(armed(prompt), false, prompt);
});

test("a standing-go phrase does not disarm, and an off phrase beside it still does", () => {
  assert.equal(decideArm({ prompt: "continue until you need me", sessionId: "a", state: ARMED, cfg: {} }).state.armed, true);
  assert.equal(decideArm({ prompt: "continue until you need me, auto torch off", sessionId: "a", state: ARMED, cfg: {} }).state.armed, false);
});

test("the auto next aliases arm, and their off forms disarm", () => {
  for (const phrase of ["auto next", "auto-next", "autonext"]) assert.equal(decideArm({ prompt: `go ${phrase}`, sessionId: "a", state: FRESH, cfg: {} }).state.armed, true, phrase);
  for (const prompt of ["auto next off", "turn off auto next", "auto-next off", "turn autonext off", "disable auto next"]) {
    assert.equal(decideArm({ prompt, sessionId: "a", state: ARMED, cfg: {} }).state.armed, false, prompt);
  }
});

test("a configured arm phrase adds to the built-in phrases, and a special character in it is literal", () => {
  const arm = (prompt, phrases, state = FRESH) => decideArm({ prompt, sessionId: "a", state, cfg: { arm_phrases: phrases } }).state.armed;
  assert.equal(arm("auto torch", ["autopilot"]), true);
  assert.equal(arm("autopilot", ["autopilot"]), true);
  assert.equal(arm("auto torch off", ["autopilot"], ARMED), false);
  assert.equal(arm("autopilot off", ["autopilot"], ARMED), false);
  assert.equal(arm("abt", ["a.t"]), false);
  assert.equal(arm("a.t", ["a.t"]), true);
  assert.equal(arm("anything", [".*"]), false);
  assert.equal(arm("anything", []), false);
  assert.equal(arm("auto-torch", []), true);
  assert.equal(arm("go (now", ["go (now"]), true);
});

test("a configured arm_phrases list extends the built-ins in the policy; repeats and case variants add nothing", () => {
  assert.deepEqual(policyOf({ arm_phrases: ["autopilot"] }).arm_phrases, [...AUTOFIRE_DEFAULTS.arm_phrases, "autopilot"]);
  assert.equal(policyOf({ arm_phrases: [...AUTOFIRE_DEFAULTS.arm_phrases, " auto torch "] }).arm_phrases, AUTOFIRE_DEFAULTS.arm_phrases);
  assert.equal(policyOf({ arm_phrases: ["Auto Torch", "AUTO-TORCH"] }).arm_phrases, AUTOFIRE_DEFAULTS.arm_phrases);
  assert.deepEqual(policyOf({ arm_phrases: ["autopilot", "autopilot", "AutoPilot", " autopilot "] }).arm_phrases, [...AUTOFIRE_DEFAULTS.arm_phrases, "autopilot"]);
  assert.equal(policyOf({ arm_phrases: [] }).arm_phrases, AUTOFIRE_DEFAULTS.arm_phrases);
});

test("adding an arm phrase leaves the built-in phrases matching one literal space while the added one tolerates any whitespace run", () => {
  const arm = (prompt, phrases) => decideArm({ prompt, sessionId: "a", state: FRESH, cfg: { arm_phrases: phrases } }).state.armed;
  assert.equal(arm("auto  torch", []), false);
  assert.equal(arm("auto  torch", ["engage now"]), false);
  assert.equal(arm("auto torch", ["engage now"]), true);
  assert.equal(arm("go engage   now", ["engage now"]), true);
});

test("a configured park verb parks a Next the defaults let run", () => {
  assert.equal(needsUser("Next: yeet the build."), false);
  assert.equal(needsUser("Next: yeet the build.", { park_verbs: [...AUTOFIRE_DEFAULTS.park_verbs, "yeet"] }), true);
  const verdict = verdictFor({ message: "Done.\n\nNext: yeet the build.", cfg: { ...BASE_CFG, park_verbs: ["yeet"] } });
  assert.match(verdict.reason, /so do NOT run it/);
});

test("every park list is read from config and replaces its default", () => {
  const without = (key, text) => needsUser(`Next: ${text}`, { [key]: [] });
  const only = (key, words, text) => needsUser(`Next: ${text}`, { [key]: words });
  assert.equal(needsUser("Next: release the package."), true);
  assert.equal(without("park_release_verbs", "release the package."), false);
  assert.equal(only("park_release_verbs", ["unleash"], "unleash the package."), true);
  assert.equal(needsUser("Next: send an email to Bob."), true);
  assert.equal(without("park_send_objects", "send an email to Bob."), false);
  assert.equal(only("park_send_objects", ["carrier pigeon"], "send a carrier pigeon."), true);
  assert.equal(needsUser("Next: post a comment."), true);
  assert.equal(without("park_post_objects", "post a comment."), false);
  assert.equal(only("park_post_objects", ["smoke signal"], "post a smoke signal."), true);
  assert.equal(needsUser("Next: forward the report to jira."), true);
  assert.equal(without("park_external_targets", "forward the report to jira."), false);
  assert.equal(only("park_external_targets", ["mastodon"], "forward the report to mastodon."), true);
  assert.equal(only("park_send_verbs", ["yodel"], "yodel to jira."), true);
  assert.equal(without("park_send_verbs", "forward the report to jira."), false);
  assert.equal(needsUser("Next: forward the report to the client."), true);
  assert.equal(without("park_external_target_nouns", "forward the report to the client."), false);
  assert.equal(only("park_external_target_nouns", ["board"], "forward the report to the board."), true);
  assert.equal(needsUser("Next: forward the report to the PR."), true);
  assert.equal(without("park_change_requests", "forward the report to the PR."), false);
  assert.equal(without("park_change_requests", "open the PR."), false);
  assert.equal(only("park_change_requests", ["CL"], "open the CL."), true);
  assert.equal(needsUser("Next: delete the prod database."), true);
  assert.equal(without("park_remote_nouns", "delete the prod database."), false);
  assert.equal(only("park_remote_nouns", ["mainframe"], "delete the mainframe."), true);
  assert.equal(needsUser("Next: drop the staging queue."), true);
  assert.equal(without("park_destroy_verbs", "drop the staging queue."), false);
  assert.equal(only("park_destroy_verbs", ["incinerat"], "incinerate the staging queue."), true);
});

test("a regex-special word in a park list matches literally and cannot widen the pattern", () => {
  const parks = (key, words, text) => needsUser(`Next: ${text}`, { [key]: words });
  assert.equal(parks("park_remote_nouns", ["a.b"], "delete a.b."), true);
  assert.equal(parks("park_remote_nouns", ["a.b"], "delete axb."), false);
  assert.equal(parks("park_remote_nouns", [".*"], "delete the build."), false);
  assert.equal(parks("park_remote_nouns", ["a.*b"], "delete a.*b."), true);
  assert.equal(parks("park_remote_nouns", ["a.*b"], "delete aXXb."), false);
  assert.equal(parks("park_verbs", ["c+d"], "build c+d and test."), true);
  assert.equal(parks("park_verbs", ["c+d"], "build ccd and test."), false);
  assert.equal(parks("park_verbs", ["x(y"], "run x(y now."), true);
  assert.equal(parks("park_verbs", ["a|b"], "run a now."), false);
  assert.equal(parks("park_verbs", ["a|b"], "run a|b now."), true);
  assert.equal(parks("park_verbs", [], "run the migration tests."), false);
  assert.equal(parks("park_change_requests", ["P+R"], "open a P+R."), true);
  assert.equal(parks("park_change_requests", ["P+R"], "open a PPR."), false);
});

test("an empty park list parks nothing; a malformed one falls back to the default list", () => {
  for (const words of [[], [""], ["  "]]) {
    assert.equal(needsUser("Next: push the branch.", { park_verbs: words }), false, JSON.stringify(words));
  }
  for (const words of ["push", null, 42, [42], ["push", null], {}]) {
    assert.equal(needsUser("Next: push the branch.", { park_verbs: words }), true, JSON.stringify(words));
    assert.equal(needsUser("Next: run the tests.", { park_verbs: words }), false, JSON.stringify(words));
  }
});

test("a malformed arm_phrases falls back to the default phrases; an empty one adds nothing", () => {
  const armed = (arm_phrases, prompt = "auto torch") => decideArm({ prompt, sessionId: "a", state: FRESH, cfg: { arm_phrases } }).state.armed;
  for (const phrases of ["autopilot", null, 7, [7]]) {
    assert.equal(armed(phrases), true, JSON.stringify(phrases));
    assert.equal(armed(phrases, "autopilot"), false, JSON.stringify(phrases));
  }
  assert.equal(armed([]), true);
  assert.equal(armed(["   "]), true);
  assert.equal(armed([], "autopilot"), false);
});

test("park words with non-word edges park", () => {
  const parks = (key, words, text) => needsUser(`Next: ${text}`, { [key]: words });
  assert.equal(parks("park_verbs", ["--force"], "run it with --force."), true);
  assert.equal(parks("park_verbs", ["c++"], "build c++ now."), true);
  assert.equal(parks("park_verbs", ["c++"], "build abc++ now."), false);
  assert.equal(parks("park_change_requests", ["#123"], "land #123."), true);
  assert.equal(parks("park_external_targets", ["@team"], "forward the report to @team."), true);
  assert.equal(parks("park_remote_nouns", ["@prod"], "delete @prod."), true);
  assert.equal(parks("park_release_verbs", ["ship!"], "ship! the package."), true);
  assert.equal(parks("park_send_objects", ["c++ mail"], "send c++ mail."), true);
  assert.equal(parks("park_post_objects", ["c++ note"], "post a c++ note."), true);
});

test("an invalid name or pronoun falls back to the generic default", () => {
  const reasonFor = (cfg) => verdictFor({ message: PARK_MESSAGE, cfg: { ...BASE_CFG, ...cfg } }).reason;
  for (const bad of [null, "", "   ", 5]) {
    const reason = reasonFor({ user_name: bad, user_subject_pronoun: bad, user_possessive_pronoun: bad });
    assert.match(reason, /this Next needs the user, so do NOT run it/, String(bad));
    assert.doesNotMatch(reason, /null|undefined|needs\s*,/, String(bad));
    const torch = armedContext(policyOf({ user_name: bad, user_subject_pronoun: bad, user_possessive_pronoun: bad }));
    assert.match(torch, /only they can do, or a choice in their domain/, String(bad));
    assert.equal(asksUserToCheck("Next: , check the logs", { user_name: bad }), false, String(bad));
  }
});

test("whitespace in configured values is trimmed and matches any whitespace run", () => {
  const parks = (key, words, text) => needsUser(`Next: ${text}`, { [key]: words });
  const armed = (phrases, prompt) => decideArm({ prompt, sessionId: "a", state: FRESH, cfg: { arm_phrases: phrases } }).state.armed;
  assert.equal(armed(["autopilot "], "autopilot"), true);
  assert.equal(armed([" engage now"], "go engage   now"), true);
  assert.equal(armed(["engage now"], "engage\tnow"), true);
  assert.equal(armed(["  "], "anything"), false);
  assert.equal(parks("park_verbs", [" yeet "], "yeet the build."), true);
  assert.equal(parks("park_change_requests", ["pull request"], "open the pull  request."), true);
  assert.equal(parks("park_change_requests", ["pull request"], "open the pullrequest."), false);
  assert.equal(parks("park_send_objects", ["carrier pigeon"], "send a carrier\tpigeon."), true);
  assert.equal(needsUser("Next: open the pull  request."), false);
  const reason = verdictFor({ message: PARK_MESSAGE, cfg: { ...BASE_CFG, user_name: " Sam ", user_subject_pronoun: " she ", user_possessive_pronoun: " her " } }).reason;
  assert.match(reason, /this Next needs Sam, so do NOT run it/);
  assert.equal(asksUserToCheck("Next: Dana  Q, check the logs", { user_name: "Dana Q" }), true);
  assert.equal(asksUserToCheck("Next: can you check the logs", { user_name: " Sam " }), true);
  assert.equal(asksUserToCheck("Next: Sam check the logs", { user_name: " Sam " }), true);
});

test("publish parks only when it is clearly outward", () => {
  const wronglyParked = [
    "Next 🔦 (new session): Read `/path/to/STATE-session2.md` (then `STATE.md` beside it) and finish from its REMAINING list: dashboard-split unit 2, each plugin's full suite once on `audit-2026-12`, merge to engram `main` locally, refresh installed plugins, prune the plugin cache, remove unit worktrees and branches except `audit/project-key`, and publish the final report.",
    "Next: Read `/path/to/STATE.md` and finish the engram audit implementation from it: commit, review and merge the five in-flight units, run the remaining units and the dashboard split, write the listed docs, run each plugin's full suite once on `audit-2026-12`, merge to engram `main` locally, prune the plugin cache, draft lane-dedupe as a lane-tune proposal, and publish the final report.",
    "Next: publish the findings page.",
    "Next: publish the final report.",
  ];
  for (const t of wronglyParked) assert.equal(needsUser(t), false, t);
  for (const t of ["publish the release", "npm publish the package", "npm publish", "publish to npm", "publish v2.1.0", "publish 2.1.0", "publish my-pkg@1.2.3 to npm", "cargo publish", "pnpm publish", "vsce publish", "poetry publish", "publish the Docker image", "publish the extension to the marketplace", "publish the site to Netlify", "publish to maven central", "publish to TestPyPI", "publish the helm chart", "publish the notes to Slack", "publish the report to Confluence", "published the package"]) {
    assert.equal(needsUser(`Next: ${t}`), true, t);
  }
  assert.equal(needsUser("Next: publish the package.", { park_publish_verbs: [] }), false);
  assert.equal(needsUser("Next: publish the sonnet.", { park_publish_local_objects: ["sonnet"] }), false);
  assert.equal(needsUser("Next: publish the report.", { park_publish_local_objects: [] }), true);
  assert.equal(needsUser("Next: broadcast the package.", { park_publish_verbs: ["broadcast"] }), true);
});

test("the defaults park what they always parked and let local work run", () => {
  for (const t of ["push main", "deploy to prod", "publish the package", "ship it", "release v2", "send an email to the team", "post a comment on the PR", "delete the prod database", "open the PR", "gh pr create", "rm -rf ~/old"]) {
    assert.equal(needsUser(`Next: ${t}`), true, t);
  }
  for (const t of ["run the tests", "build the release build", "delete the local branch", "merge the branch locally", "rm -rf node_modules"]) {
    assert.equal(needsUser(`Next: ${t}`), false, t);
  }
});

let base, cwd, priorConfigDir;
before(() => {
  base = mkdtempSync(join(tmpdir(), "engram-policy-"));
  cwd = join(base, "proj");
  mkdirSync(join(cwd, ".git"), { recursive: true });
  priorConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
});
after(() => {
  if (priorConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = priorConfigDir;
  rmSync(base, { recursive: true, force: true });
});

test("autofire policy keys merge per key: defaults, then global, then project", () => {
  assert.equal(autofireConfig(cwd).user_name, "the user");
  assert.deepEqual(autofireConfig(cwd).arm_phrases, ["auto torch", "auto-torch", "autotorch", "auto next", "auto-next", "autonext"]);
  mkdirSync(join(base, "cfg", "engram"), { recursive: true });
  writeFileSync(join(base, "cfg", "engram", "config.json"), JSON.stringify({ autofire: { ...SAM, arm_phrases: ["autopilot"] } }));
  assert.deepEqual(autofireConfig(cwd), { ...AUTOFIRE_DEFAULTS, ...SAM, arm_phrases: ["autopilot"] });
  mkdirSync(join(cwd, ".engram"), { recursive: true });
  writeFileSync(join(cwd, ".engram", "config.json"), JSON.stringify({ autofire: { arm_phrases: ["engage"], park_verbs: ["yeet"] } }));
  const merged = autofireConfig(cwd);
  assert.deepEqual([merged.user_name, merged.arm_phrases, merged.park_verbs], ["Sam", ["engage"], ["yeet"]]);
  assert.deepEqual(merged.park_remote_nouns, AUTOFIRE_DEFAULTS.park_remote_nouns);
});

test("dashboard messages are read for the run's project, so its configured name's earlier sender is recognised", () => {
  const project = join(base, "proj-dana");
  mkdirSync(join(project, ".git"), { recursive: true });
  mkdirSync(join(project, ".engram"), { recursive: true });
  writeFileSync(join(project, ".engram", "config.json"), JSON.stringify({ autofire: { user_name: "Dana" } }));
  const message = (sender) => ({ type: "queue-operation", operation: "enqueue", timestamp: "2026-11-23T10:00:00Z", content: `<cross-session-message from-name="${sender}">\nhi\n</cross-session-message>` });
  const file = transcriptPath(project, "dana-session");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, [message("Dana (engram dashboard)"), message("the user (engram dashboard)"), message("someone else")].map((e) => JSON.stringify(e)).join("\n") + "\n");
  assert.deepEqual(dashboardMessages(project, ["dana-session"]).map((m) => m.text), ["hi", "hi"]);
});
