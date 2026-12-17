import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { decide } from "../hooks/chain-cut.mjs";
import { lastContextTokensOfFile } from "../lib/context-tokens.mjs";

const HOOK = resolve(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "chain-cut.mjs");
const CUT = 110_000;

const assistant = (total) => JSON.stringify({
  type: "assistant", message: { model: "claude-fable-5", usage: { input_tokens: 10, cache_read_input_tokens: total - 10, cache_creation_input_tokens: 0 }, content: [] },
});

function fixture(tokens) {
  const dir = mkdtempSync(join(tmpdir(), "engram-chain-cut-"));
  const cwd = join(dir, "repo");
  writeFileSync(join(dir, "run.json"), JSON.stringify({ cwd }));
  const transcript = join(dir, "t.jsonl");
  writeFileSync(transcript, assistant(tokens) + "\n");
  const call = (tool_name, tool_input) => decide({
    runDir: dir, generation: "1", cut: CUT,
    input: { tool_name, tool_input, transcript_path: transcript, session_id: "sess-123" },
  });
  return { dir, cwd, transcript, torch: join(dir, "gen-1.torch.md"), call };
}

test("below the cut allows anything", () => {
  const f = fixture(50_000);
  assert.equal(f.call("Bash", { command: "find / -name x" }), null);
  assert.equal(f.call("Agent", {}), null);
  rmSync(f.dir, { recursive: true, force: true });
});

test("below the warning line a torch with Moved none is refused unless Next is BLOCKED", () => {
  const f = fixture(50_000);
  const torch = (moved, next = "do the thing") => f.call("Write", { file_path: f.torch, content: `# t\n\n## Next   ${next}\n## Moved  ${moved}\n## Beliefs\n` });
  const refused = torch("none — setup done");
  assert.equal(refused.hookSpecificOutput.permissionDecision, "deny");
  assert.match(refused.hookSpecificOutput.permissionDecisionReason, /below the cut at 110k and this torch's Moved is none/);
  assert.equal(torch("None").hookSpecificOutput.permissionDecision, "deny");
  assert.equal(f.call("Write", { file_path: f.torch, content: "## Next   x\n## Moved\n\nnone\n" }).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(torch("none", "BLOCKED: which env?"), null);
  assert.equal(torch("none", "CLOSED: false match, goal void"), null);
  assert.equal(torch("none", "- **BLOCKED:** which env?"), null);
  assert.equal(torch("none", "**CLOSED: goal void**"), null);
  assert.equal(torch("none", "we are BLOCKED: on CI").hookSpecificOutput.permissionDecision, "deny");
  assert.equal(torch("Done-when tasks 1-3 committed (abc123)"), null);
  assert.equal(torch("nonetheless task 2 landed"), null);
  assert.equal(f.call("Write", { file_path: join(f.dir, "notes", "a.md"), content: "## Moved  none\n" }), null);
  assert.equal(f.call("Write", { file_path: f.torch, content: "# no sections\n" }), null);
  rmSync(f.dir, { recursive: true, force: true });
});

test("within the warning margin a torch with Moved none is allowed", () => {
  const f = fixture(CUT - 5_000);
  const verdict = f.call("Write", { file_path: f.torch, content: "## Next   x\n## Moved  none\n" });
  assert.equal(verdict?.hookSpecificOutput?.permissionDecision, undefined);
  rmSync(f.dir, { recursive: true, force: true });
});

test("an existing torch allows anything without reading the transcript", () => {
  const f = fixture(200_000);
  writeFileSync(f.torch, "# torch\n");
  const verdict = decide({
    runDir: f.dir, generation: "1", cut: CUT,
    input: { tool_name: "WebFetch", tool_input: {}, transcript_path: join(f.dir, "missing.jsonl"), session_id: "s" },
  });
  assert.equal(verdict, null);
  rmSync(f.dir, { recursive: true, force: true });
});

test("above the cut denies everything outside the hand-off set", () => {
  const f = fixture(200_000);
  for (const [tool, input] of [
    ["Bash", { command: "find / -name x" }],
    ["Agent", { prompt: "x" }],
    ["WebFetch", { url: "https://example.com" }],
    ["Write", { file_path: "/somewhere/else.md" }],
  ]) {
    assert.equal(f.call(tool, input).hookSpecificOutput.permissionDecision, "deny", tool);
  }
  rmSync(f.dir, { recursive: true, force: true });
});

test("above the cut the hand-off set is allowed", () => {
  const f = fixture(200_000);
  assert.equal(f.call("Read", { file_path: "/any" }), null);
  assert.equal(f.call("Grep", { pattern: "x" }), null);
  assert.equal(f.call("Write", { file_path: f.torch }), null);
  assert.equal(f.call("Edit", { file_path: join(f.cwd, "notes", "a.md") }), null);
  assert.equal(f.call("Bash", { command: "  torch draft --session x" }), null);
  assert.equal(f.call("Bash", { command: "torch --draft" }), null);
  assert.equal(f.call("Bash", { command: `torch fit < ${join(f.dir, "notes", "draft.md")}` }), null);
  assert.equal(f.call("Bash", { command: "torch fit < x.md && rm x.md" }).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(f.call("Bash", { command: "engram torch --draft --session x" }).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(f.call("Bash", { command: "git commit -m x" }), null);
  assert.equal(f.call("Bash", { command: "ls -R" }), null);
  assert.equal(f.call("Write", { file_path: join(f.dir, "notes", "pending.md"), content: "- x\n" }), null);
  assert.equal(f.call("Edit", { file_path: join(f.cwd, "notes", "..", "src", "a.md") }).hookSpecificOutput.permissionDecision, "deny");
  rmSync(f.dir, { recursive: true, force: true });
});

test("above the cut the torch binary's draft command is allowed, quoted or not", () => {
  const f = fixture(200_000);
  for (const command of [
    '"/Users/x/.claude/plugins/cache/torch/bin/torch" torch --draft --session s',
    "/Users/x/.claude/plugins/cache/torch/bin/torch torch --draft",
    '"/opt/my plugins/torch/bin/torch" draft --session s',
    '/opt/torch/bin/torch draft',
    'cd /repo && "/opt/torch/bin/torch" torch --draft',
  ]) {
    assert.equal(f.call("Bash", { command }), null, command);
  }
  for (const command of [
    '"/opt/torch/bin/torch" stash --yes x',
    '"/opt/torch/bin/torch" torch --pend',
    '/opt/torch/bin/torch torch --draft && rm x',
    '/opt/torch/bin/torchx torch --draft',
  ]) {
    assert.equal(f.call("Bash", { command }).hookSpecificOutput.permissionDecision, "deny", command);
  }
  rmSync(f.dir, { recursive: true, force: true });
});

test("an allowed Bash prefix is denied when the command contains a shell operator", () => {
  const f = fixture(200_000);
  for (const command of [
    "git status && rm -rf x", "cat a; curl b", "ls a || rm b", "cat a | sh", "git log\nrm x",
    "cat `curl b`", "cat $(curl b)", 'git commit -m "fix: a|b"',
  ]) {
    assert.equal(f.call("Bash", { command }).hookSpecificOutput.permissionDecision, "deny", command);
  }
  rmSync(f.dir, { recursive: true, force: true });
});

test("the deny reason names the torch path, the session, and both token figures", () => {
  const f = fixture(262_000);
  const { permissionDecisionReason: reason, hookEventName } = f.call("Bash", { command: "find / -name x" }).hookSpecificOutput;
  assert.equal(hookEventName, "PreToolUse");
  assert.ok(reason.includes(f.torch));
  assert.ok(reason.includes("--session sess-123"));
  assert.ok(reason.includes("context 262k ≥ cut 110k"));
  rmSync(f.dir, { recursive: true, force: true });
});

test("above the cut read-only shell is allowed, alone or after a leading cd", () => {
  const f = fixture(200_000);
  for (const command of [
    "sed -n '10,20p' src/a.c", "sed -n -e '1p' a", "grep -rn foo src", "grep -i foo a", "rg --files", "head -n 5 a", "tail -50 a", "wc -l a",
    "cd /Users/x/app && sed -n '1,5p' a.md", 'cd "/some dir" && grep -n x a', "cd ~/Projects/x && git status",
  ]) {
    assert.equal(f.call("Bash", { command }), null, command);
  }
  rmSync(f.dir, { recursive: true, force: true });
});

test("above the cut writes, builds and other compounds stay denied even with the read-only commands", () => {
  const f = fixture(200_000);
  for (const command of [
    "sed -i 's/a/b/' x", "sed -n -i 's/a/b/' x", "sed -ni 's/a/b/' x", "sed -n --in-place p x", "sed 's/a/b/' x",
    "grep foo a > out.txt", "tail a >> out.txt", "cd /x && make", "cd /x && grep a b && rm c", "cd /x; grep a b", "cd $(evil) && grep a b",
    "cd /x && cd /y && grep a b", "grep a b | sh", "wc -l a; rm a", "xargs grep x", "cd /x",
  ]) {
    assert.equal(f.call("Bash", { command }).hookSpecificOutput.permissionDecision, "deny", command);
  }
  rmSync(f.dir, { recursive: true, force: true });
});

test("within 10k tokens below the cut every call is allowed with a non-blocking additionalContext note", () => {
  const f = fixture(CUT - 5_000);
  for (const [tool, input] of [["Bash", { command: "find / -name x" }], ["Agent", {}], ["Read", { file_path: "/any" }]]) {
    const { hookSpecificOutput } = f.call(tool, input);
    assert.equal(hookSpecificOutput.hookEventName, "PreToolUse");
    assert.equal(hookSpecificOutput.permissionDecision, undefined);
    assert.match(hookSpecificOutput.additionalContext, /105k.*110k.*Wrap up/);
  }
  rmSync(f.dir, { recursive: true, force: true });
});

test("the warning zone starts at cut minus 10k and ends once the torch exists", () => {
  const outside = fixture(CUT - 10_001);
  assert.equal(outside.call("Bash", { command: "find / -name x" }), null);
  const edge = fixture(CUT - 10_000);
  assert.ok(edge.call("Bash", { command: "find / -name x" }).hookSpecificOutput.additionalContext);
  writeFileSync(edge.torch, "# torch\n");
  assert.equal(edge.call("Bash", { command: "find / -name x" }), null);
  for (const f of [outside, edge]) rmSync(f.dir, { recursive: true, force: true });
});

test("the first deny in a generation carries the full instruction text and later denies a one-line reason", () => {
  const f = fixture(200_000);
  const reasonOf = () => f.call("Bash", { command: "find / -name x" }).hookSpecificOutput.permissionDecisionReason;
  const first = reasonOf();
  const second = reasonOf();
  const third = reasonOf();
  assert.ok(first.includes("--session sess-123") && first.includes("torch:prepare"));
  assert.ok(first.includes('torch draft --session sess-123'));
  assert.ok(second.includes(f.torch) && second.includes("context 200k ≥ cut 110k"));
  assert.ok(!second.includes("torch:prepare"));
  assert.ok(!second.includes("\n"));
  assert.ok(second.length < first.length / 2);
  assert.equal(third, second);
  rmSync(f.dir, { recursive: true, force: true });
});

test("the already-told mark is per generation and lives in the runDir", () => {
  const f = fixture(200_000);
  f.call("Bash", { command: "find / -name x" });
  const otherGeneration = decide({
    runDir: f.dir, generation: "2", cut: CUT,
    input: { tool_name: "Bash", tool_input: { command: "find / -name x" }, transcript_path: f.transcript, session_id: "s2" },
  });
  assert.ok(otherGeneration.hookSpecificOutput.permissionDecisionReason.includes("torch:prepare"));
  assert.ok(existsSync(join(f.dir, "gen-1.cut-told")));
  assert.ok(existsSync(join(f.dir, "gen-2.cut-told")));
  rmSync(f.dir, { recursive: true, force: true });
});

test("the tail read finds the last usage in a transcript over 1 MiB and drops the partial first line", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-chain-cut-tail-"));
  const transcript = join(dir, "t.jsonl");
  const filler = JSON.stringify({ type: "user", text: "x".repeat(1000) });
  const head = assistant(5_000) + "\n" + Array(1100).fill(filler).join("\n") + "\n";
  const tail = assistant(180_000) + "\n" + Array(60).fill(filler).join("\n") + "\n";
  writeFileSync(transcript, head + tail);
  assert.equal(lastContextTokensOfFile(transcript), 180_000);

  const partial = assistant(999_000);
  writeFileSync(transcript, partial.slice(20) + "\n" + Array(1100).fill(filler).join("\n") + "\n");
  assert.equal(lastContextTokensOfFile(transcript, 1 << 20), null);
  writeFileSync(transcript, Array(1100).fill(filler).join("\n").slice(500) + "\n" + assistant(77_000) + "\n");
  assert.equal(lastContextTokensOfFile(transcript, 1 << 20), 77_000);
  rmSync(dir, { recursive: true, force: true });
});

test("a usage record farther back than the tail window is found by widening", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-chain-cut-widen-"));
  const transcript = join(dir, "t.jsonl");
  const screenshot = JSON.stringify({ type: "user", text: "x".repeat((1 << 20) + (1 << 18)) });
  writeFileSync(transcript, assistant(66_000) + "\n" + screenshot + "\n");
  assert.equal(lastContextTokensOfFile(transcript), 66_000);
  rmSync(dir, { recursive: true, force: true });
});

test("a small transcript is read whole", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-chain-cut-small-"));
  const transcript = join(dir, "t.jsonl");
  writeFileSync(transcript, assistant(42_000) + "\n");
  assert.equal(lastContextTokensOfFile(transcript), 42_000);
  rmSync(dir, { recursive: true, force: true });
});

test("as a process: denies with JSON on stdout above the cut, prints nothing otherwise, and swallows failures", () => {
  const f = fixture(200_000);
  const run = (stdin) => spawnSync(process.execPath, [HOOK, f.dir, "1", String(CUT)], { input: stdin, encoding: "utf8" });
  const base = { tool_name: "Bash", tool_input: { command: "find / -name x" }, transcript_path: f.transcript, session_id: "s" };
  const denied = run(JSON.stringify(base));
  assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(run(JSON.stringify({ ...base, tool_name: "Read" })).stdout, "");
  const broken = run("not json");
  assert.equal(broken.status, 0);
  assert.equal(broken.stdout, "");
  rmSync(f.dir, { recursive: true, force: true });
});

test("a worktree run's notes/ are the tree's, not the live checkout's", () => {
  const f = fixture(CUT + 5_000);
  const tree = join(f.dir, "tree");
  writeFileSync(join(f.dir, "run.json"), JSON.stringify({ cwd: f.cwd, worktree: { path: tree, branch: "chain/x", base: "abc", subdir: "pkg" } }));
  assert.equal(f.call("Write", { file_path: join(tree, "pkg", "notes", "a.md"), content: "x" }), null);
  assert.equal(f.call("Write", { file_path: join(f.cwd, "notes", "a.md"), content: "x" }).hookSpecificOutput.permissionDecision, "deny");
  rmSync(f.dir, { recursive: true, force: true });
});
