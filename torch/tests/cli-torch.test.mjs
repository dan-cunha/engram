// torch CLI integration tests — torch draft. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { env, tc, seedTranscript, tool, draft } from "./cli-helpers.mjs";
import { fakeAdapter } from "./tracker-helpers.mjs";
import { renderDraft } from "../lib/torch.mjs";

const ISSUE_FROM_BRANCH = `console.log(JSON.stringify({ issue: /PROJ-\\d+/.exec(process.argv.at(-1))?.[0] ?? null, review: null }));`;

test("torch --draft fills Where from git + transcript and offers plan headings verbatim", () => {
  const e = env();
  mkdirSync(join(e.cfg, "torch"), { recursive: true });
  writeFileSync(join(e.cfg, "torch", "config.json"), JSON.stringify({ tracker: { command: [fakeAdapter(join(e.base, "issue-from-branch.mjs"), ISSUE_FROM_BRANCH)] } }));
  const g = (...a) => execFileSync("git", ["-C", e.proj, "-c", "user.email=t@t", "-c", "user.name=t", ...a],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  g("init", "-q");
  g("checkout", "-q", "-b", "feat/PROJ-99999-thing");
  mkdirSync(join(e.proj, "lib"), { recursive: true });
  writeFileSync(join(e.proj, "lib", "thing.mjs"), "export const x = 1;\n");
  writeFileSync(join(e.proj, "PLAN.md"), "# The plan\n\n## Step one: wire the CLI\nb\n\n## Step two: shrink the skill\nb\n");
  g("add", "-A");
  g("commit", "-q", "-m", "seed");
  seedTranscript(e, "aaaaaaaa-1111-2222-3333-444444444444", [
    { type: "user", cwd: e.proj, gitBranch: "feat/PROJ-99999-thing", timestamp: new Date().toISOString(), message: { role: "user", content: "go" } },
    tool("Edit", { file_path: join(e.proj, "lib", "thing.mjs") }),
    tool("Read", { file_path: join(e.proj, "PLAN.md") }),
    tool("Bash", { command: `cd ${e.proj} && node --test tests/*.test.mjs | tail -5` }),
  ]);
  const r = draft(e, []);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^## Where {2}.*@feat\/PROJ-99999-thing clean at [0-9a-f]{7}/m, r.out);
  assert.match(r.out, /PROJ-99999 ·/, "ticket derived from the branch");
  assert.match(r.out, /tests `node --test tests\/\*\.test\.mjs`/, "the command it ran, not a guess");
  assert.match(r.out, /lib\/thing\.mjs/, "edited file is a key path");
  assert.match(r.out, /^## Plan {3}\S*PLAN\.md — step <n>/m);
  assert.match(r.out, /^## Next {3}<you:/m, "the model half is left as placeholders");
  assert.match(r.err, /## Step one: wire the CLI/, "headings offered verbatim, to copy not paraphrase");
  assert.doesNotMatch(r.out, /## State/, "State is off by default — the draft never offers the section");
  assert.match(r.err, /fit: \d+ deterministic chars \/ 1800 — \d+ left/);
  assert.match(r.err, /skip `torch fit`/, "a roomy deterministic half spends no fit call");
  assert.doesNotMatch(r.out, /deterministic chars/, "the budget never lands in the pasteable torch");
  rmSync(e.base, { recursive: true, force: true });
});

test("renderDraft reports deterministic lines used, the line cap and lines left, and measures when under 5 lines remain", () => {
  const e = env();
  const was = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = e.cfg;
  const tracker = { issue: () => null, branch: () => ({ issue: null, review: null, reviewUnknown: null }) };
  try {
    const roomy = renderDraft({ cwd: e.proj, tracker });
    assert.equal(roomy.detLines, 1);
    assert.equal(roomy.lineCap, 15);
    assert.match(roomy.stderr, /fit: \d+ deterministic chars \/ 1800 — \d+ left · 1 deterministic lines \/ 15 — 14 left, .*skip `torch fit`/);
    const tight = renderDraft({ cwd: e.proj, tracker, maxLines: 5 });
    assert.equal(tight.over, 0);
    assert.match(tight.stderr, /1 deterministic lines \/ 5 — only 4 left, .*measure with `torch fit` before emitting/);
    const edge = renderDraft({ cwd: e.proj, tracker, maxLines: 6 });
    assert.match(edge.stderr, /— 5 left, .*skip `torch fit`/);
    const over = renderDraft({ cwd: e.proj, tracker, maxLines: 0 });
    assert.equal(over.over, 1);
    assert.match(over.stderr, /OVER: \d+ deterministic chars \/ 1800 · 1 deterministic lines \/ 0 — .*never truncate/);
  } finally {
    if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was;
    rmSync(e.base, { recursive: true, force: true });
  }
});

test("torch --draft fails loud on an unknown session and an over-cap deterministic half", () => {
  const e = env();
  const ghost = draft(e, ["--session", "ghost"]);
  assert.equal(ghost.code, 1);
  assert.match(ghost.err, /no transcript for session "ghost"/);
  const over = draft(e, ["--max", "5"]);
  assert.equal(over.code, 1);
  assert.match(over.err, /OVER: \d+ deterministic chars \/ 5/);
  assert.match(over.err, /never truncate/);
  const det = Number(/fit: (\d+) deterministic/.exec(draft(e, []).err)[1]);
  const tight = draft(e, ["--max", String(det + 20)]);
  assert.equal(tight.code, 0, tight.err);
  assert.match(tight.err, /only 20 left .*measure with `torch fit` before emitting/);
  assert.match(draft(e, ["--help"]).out, /torch draft/, "bare torch prints its usage");
  rmSync(e.base, { recursive: true, force: true });
});

// Traps ride the paste chain, so the count is read back out of the transcript — never off disk.
test("torch --draft carries prior traps forward incremented, immune to skill bodies and its own output", () => {
  const e = env();
  const ts = new Date().toISOString();
  seedTranscript(e, "bbbbbbbb-1111-2222-3333-444444444444", [
    { type: "user", cwd: e.proj, timestamp: ts, message: { role: "user", content: [{ type: "text", text: "<command-name>/torch:prepare</command-name>\nBase directory for this skill: /x\n\n- [doc-example·7] a documented example, not a trap\n" }] } },
    { type: "user", cwd: e.proj, timestamp: ts, message: { role: "user", content: "# ship the thing\n\n## Traps\n- [glob·2] a bare dir arg mis-parses\n- [tether·0] a device timeout is gnirehtet\n" } },
    { type: "assistant", timestamp: ts, message: { content: [{ type: "text", text: "## Traps\n- [ghost·9] my own emitted torch" }] } },
  ]);
  const r = draft(e, []);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^- \[glob·3\] a bare dir arg mis-parses$/m, r.out);
  assert.match(r.out, /^- \[tether·1\] a device timeout is gnirehtet$/m);
  assert.doesNotMatch(r.out, /doc-example/, "an injected skill body is not a prior torch");
  assert.doesNotMatch(r.out, /ghost/, "the assistant's own torch would double-increment");
  assert.match(r.err, /traps to AUDIT: 2 — counts ALREADY incremented/);
  assert.match(r.err, /^ {2}\[glob·3\]$/m, "every carried trap gets its own audit line");
  assert.match(r.out, /<you: AUDIT every line above/);
  assert.doesNotMatch(r.err, /fires:/, "traps ride indefinitely — no promotion threshold is ever flagged");
  rmSync(e.base, { recursive: true, force: true });
});

test("torch --draft recovers counts from a torch delivered by the SessionStart hook after /clear", () => {
  const e = env();
  const ts = new Date().toISOString();
  const engramIndex = "# engram\n- [some-memory] a memory line\n- [glob·7] a memory quoting a trap-shaped line\n";
  const torch = "Torch carried from the previous session (via /torch then /clear). Its `## Next` runs on the first turn:\n# ship\n\n## Next\ngo\n## Beliefs\n- [arena·1] the arena is unbound\n## Traps\n- [glob·2] a bare dir arg mis-parses\n";
  seedTranscript(e, "99999999-1111-2222-3333-444444444444", [
    { type: "attachment", cwd: e.proj, timestamp: ts, attachment: { type: "hook_additional_context", content: [engramIndex, torch] } },
    { type: "attachment", cwd: e.proj, timestamp: ts, attachment: { type: "hook_success", hookEvent: "SessionStart", stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: "## Traps\n- [echo·8] the same torch as raw hook stdout" } }) } },
    { type: "user", cwd: e.proj, timestamp: ts, message: { role: "user", content: ["- [raw·4] a raw string in a user array"] } },
    { type: "user", cwd: e.proj, timestamp: ts, message: { role: "user", content: "go" } },
  ]);
  const r = draft(e, []);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^- \[glob·3\] a bare dir arg mis-parses$/m, r.out);
  assert.match(r.out, /^- \[arena·2\] the arena is unbound$/m);
  assert.doesNotMatch(r.out, /echo|raw·|glob·8/);
  rmSync(e.base, { recursive: true, force: true });
});

test("torch --draft prefers a torch loaded later in the session over the one the hook delivered", () => {
  const e = env();
  const ts = new Date().toISOString();
  const hooked = "Torch carried from the previous session (via /torch then /clear). Its `## Next` runs on the first turn:\n## Traps\n- [glob·2] from the hook torch\n";
  seedTranscript(e, "88888888-1111-2222-3333-444444444444", [
    { type: "attachment", cwd: e.proj, timestamp: ts, attachment: { type: "hook_additional_context", content: [hooked] } },
    { type: "user", cwd: e.proj, timestamp: ts, message: { role: "user", content: [{ type: "tool_result", content: "## Traps\n- [arena·4] from the resumed torch\n" }] } },
  ]);
  const r = draft(e, []);
  assert.match(r.out, /^- \[arena·5\] from the resumed torch$/m, r.out);
  assert.doesNotMatch(r.out, /glob/);
  rmSync(e.base, { recursive: true, force: true });
});

test("torch --draft carries ## Beliefs at N+1 and keeps them out of the traps", () => {
  const e = env();
  const ts = new Date().toISOString();
  seedTranscript(e, "cccccccc-1111-2222-3333-444444444444", [
    { type: "user", cwd: e.proj, timestamp: ts, message: { role: "user", content: "# ship\n\n## Moved  none\n## Next   go\n## Beliefs\n- [arena·1] the arena is unbound — evidence: gen-3.jsonl — check: `grep -c bound log` → 0\n## Traps\n- [glob·2] a bare dir arg mis-parses\n" } },
  ]);
  const r = draft(e, []);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^## Beliefs\n- \[arena·2\] the arena is unbound — evidence: gen-3\.jsonl — check: `grep -c bound log` → 0$/m, r.out);
  assert.match(r.out, /^- \[glob·3\] a bare dir arg mis-parses$/m);
  assert.doesNotMatch(r.out.split("## Traps")[1], /arena/);
  assert.match(r.err, /beliefs carried: 1/);
  rmSync(e.base, { recursive: true, force: true });
});

test("torch --draft reads traps out of tool output only when nothing was pasted", () => {
  const e = env();
  const ts = new Date().toISOString();
  const resumed = { type: "user", cwd: e.proj, timestamp: ts, message: { role: "user", content: [{ type: "tool_result", content: "# ship it\n\n## Traps\n- [resumed·1] came back via engram resume\n" }] } };
  seedTranscript(e, "dddddddd-1111-2222-3333-444444444444", [resumed]);
  assert.match(draft(e, []).out, /^- \[resumed·2\] came back via engram resume$/m, "the resume path still carries");

  const e2 = env();
  seedTranscript(e2, "eeeeeeee-1111-2222-3333-444444444444", [
    { type: "user", cwd: e2.proj, timestamp: ts, message: { role: "user", content: [{ type: "tool_result", content: "## Traps\n- [quoted·5] a doc that merely quotes a trap line\n" }] } },
    { type: "user", cwd: e2.proj, timestamp: ts, message: { role: "user", content: "## Traps\n- [pasted·0] the real prior torch\n" } },
  ]);
  const r = draft(e2, []);
  assert.match(r.out, /^- \[pasted·1\] the real prior torch$/m, "a paste outranks tool output, whatever the order");
  assert.doesNotMatch(r.out, /quoted/);

  const e3 = env();
  const dump = `${"filler line\n".repeat(700)}## Traps\n- [dumped·4] a doc dump is longer than any torch can be\n`;
  seedTranscript(e3, "ffffffff-1111-2222-3333-444444444444", [
    { type: "user", cwd: e3.proj, timestamp: ts, message: { role: "user", content: [{ type: "tool_result", content: dump }] } },
  ]);
  assert.doesNotMatch(draft(e3, []).out, /dumped/, "over 4x the cap, so it is a document, not a torch");

  rmSync(e.base, { recursive: true, force: true });
  rmSync(e2.base, { recursive: true, force: true });
  rmSync(e3.base, { recursive: true, force: true });
});

test("torch --draft still reads traps from a resumed stash written under the old 3500-char cap", () => {
  const e = env();
  const body = `## Traps\n- [legacy·2] a trap in a torch from before the cap dropped\n${"filler line\n".repeat(291)}`.slice(0, 3500);
  const resumed = `─── legacy-stash ───\n${body}\n\n(popped — stash deleted; the thread is ephemeral again. Re-stash at session end if still dangling.)\n`;
  assert.ok(resumed.length > 3600);
  seedTranscript(e, "99999999-1111-2222-3333-444444444444", [
    { type: "user", cwd: e.proj, timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "tool_result", content: resumed }] } },
  ]);
  assert.match(draft(e, []).out, /^- \[legacy·3\] a trap in a torch from before the cap dropped$/m);
  rmSync(e.base, { recursive: true, force: true });
});

test("torch --draft says so when no prior traps are in the transcript", () => {
  const e = env();
  seedTranscript(e, "cccccccc-1111-2222-3333-444444444444", [
    { type: "user", cwd: e.proj, timestamp: new Date().toISOString(), message: { role: "user", content: "go" } },
  ]);
  const r = draft(e, []);
  assert.match(r.out, /^## Traps {2}<you: \[id·0\] lines/m);
  assert.match(r.err, /note: no prior-torch traps in this session's transcript/);
  rmSync(e.base, { recursive: true, force: true });
});

function seedTwo(e) {
  const sib = join(e.base, "sibling");
  mkdirSync(join(sib, ".git"), { recursive: true });
  const now = Date.now();
  const rec = (cwd) => [{ type: "user", cwd, timestamp: new Date().toISOString(), message: { role: "user", content: "go" } }];
  seedTranscript(e, "bbbbbbbb-1111-2222-3333-444444444444", rec(e.proj), e.proj);
  seedTranscript(e, "cccccccc-1111-2222-3333-444444444444", rec(sib), sib);
  const older = new Date(now - 60000);
  utimesSync(join(e.cfg, "projects", sib.replace(/[^A-Za-z0-9]/g, "-"), "cccccccc-1111-2222-3333-444444444444.jsonl"), older, older);
  return sib;
}

test("torch --draft --session finds a session that started in a sibling folder", () => {
  const e = env();
  seedTwo(e);
  const r = draft(e, ["--session", "cccccccc"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /cccccccc/);
  assert.doesNotMatch(r.err, /bbbbbbbb/);
  rmSync(e.base, { recursive: true, force: true });
});

test("torch --draft prefers CLAUDE_CODE_SESSION_ID over the newer transcript for the cwd", () => {
  const e = env();
  seedTwo(e);
  const r = draft(e, [], { sessionEnv: "cccccccc-1111-2222-3333-444444444444" });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /cccccccc/);
  assert.doesNotMatch(r.err, /bbbbbbbb/);
  assert.match(draft(e, []).err, /bbbbbbbb/, "no env id: newest for the cwd");
  rmSync(e.base, { recursive: true, force: true });
});

test("torch --draft falls back to the cwd transcript when CLAUDE_CODE_SESSION_ID is not found", () => {
  const e = env();
  seedTwo(e);
  const r = draft(e, [], { sessionEnv: "ffffffff-no-such-session" });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /bbbbbbbb/);
  const explicit = draft(e, ["--session", "ffffffff"], { sessionEnv: "cccccccc" });
  assert.equal(explicit.code, 1, "an explicit miss still errors");
  rmSync(e.base, { recursive: true, force: true });
});
