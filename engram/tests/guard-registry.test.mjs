// The guard's command registry: which engram, dashboard and torch invocations write the store. Run: node --test tests/guard-registry.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { COMMANDS, commandWritesStore } from "../lib/handoff-commands.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD = join(ROOT, "hooks", "guard.mjs");

function verdict(tool, key, text) {
  const out = execFileSync(process.execPath, [GUARD], {
    input: JSON.stringify({ tool_name: tool, tool_input: { [key]: text } }),
    env: { ...process.env, CLAUDE_CONFIG_DIR: "/tmp/engram-registry-test-cfg" },
    encoding: "utf8",
  }).trim();
  return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : null;
}

const CAPTURE_SAVE = join(ROOT, "skills", "capture", "save.mjs");

// [input, Bash command-position verdict, exec code-string verdict]
const GUARD_TABLE = [
  ["engram add x", null, null],
  ["engram prune x", null, null],
  ["engram state --json", null, null],
  ["engram config prepare --json", null, null],
  ["engram autotorch-state --json TMUX_PANE=%1", null, null],
  ["engram autotorch-root --json", null, null],
  ["engram api /api/ping", null, null],
  ["engram resume", null, null],
  ["engram resume my-slug", "ask", "ask"],
  ["engram resume --help", null, null],
  ["engram fit body", null, null],
  ["engram fit --json --max=3000", null, null],
  ["engram torch --draft", null, null],
  ["engram stash --yes body", "ask", "ask"],
  ["engram stash", "ask", "ask"],
  ["engram stash ls", null, null],
  ["engram stash ls --all", null, null],
  ["engram stash ls --json --stash-dir=/x", null, null],
  ["engram stash --json --yes --run=a/b body", "ask", "ask"],
  ["engram resume --json --stash-dir=/x my-slug", "ask", "ask"],
  ["engram resume --json", null, null],
  ["engram stash rename a b", null, null],
  ["engram stash prune", "ask", "ask"],
  ["engram stash prune --blocked", "ask", "ask"],
  ["engram chain status", null, null],
  ["dashboard resume my-slug", "ask", "ask"],
  ["dashboard resume", null, null],
  ["dashboard stash --yes body", "ask", "ask"],
  ["dashboard stash ls", null, null],
  ["dashboard stash rename a b", null, null],
  ["dashboard dashboard --no-open", null, null],
  ["dashboard api /api/ping", null, null],
  ["dashboard state --json", null, null],
  ["/p/dashboard/bin/dashboard stash --yes body", "ask", "ask"],
  ["my-dashboard stash x", null, "ask"],
  ["torch resume my-slug", "ask", "ask"],
  ["torch resume", null, null],
  ["/p/torch/bin/torch stash --yes body", "ask", "ask"],
  ["torch stash ls", null, null],
  ["torch stash ls --all --json", null, null],
  ["torch stash rename a b", null, null],
  ["torch stash prune --apply", "ask", "ask"],
  ["torch --draft", null, null],
  ["torch pend --auto", null, null],
  ["echo hi | torch stash --yes x", "ask", "ask"],
  ['run({cmd: "torch stash prune"})', null, "ask"],
  ["echo 'engram resume my-slug'", null, "ask"],
  ["echo 'engram resume'", null, null],
  ["echo 'engram stash ls'", null, null],
  ["echo 'engram stash rename a b'", null, null],
  ["echo 'engram stash'", null, "ask"],
  ['run({cmd: "engram resume my-slug"})', null, "ask"],
  ['run({cmd: "engram resume"})', null, null],
  ['run({cmd: "engram stash ls"})', null, null],
  ['run({cmd: "engram stash rename a b"})', null, null],
  ['run({cmd: "engram stash prune"})', null, "ask"],
  ["engram resume '--help'", null, null],
  ["engram resume -", "ask", "ask"],
  ["engram resume -auth", "ask", "ask"],
  ["engram resume -h", null, null],
  ["sudo --user root engram resume", null, null],
  ["engram resume 2>/dev/null", null, null],
  ["engram resume 2>&1", null, null],
  ["engram resume > /tmp/x", null, null],
  ["engram resume >>/tmp/x", null, null],
  ["engram resume < /tmp/x", null, null],
  ["engram resume # list", null, null],
  ["engram resume\ngit status", null, null],
  ["engram resume my-slug 2>/dev/null", "ask", "ask"],
  ['run({cmd: "engram resume", timeout: 5})', null, null],
  ["// engram resume lists stashes\nrun({cmd: 'ls'})", null, null],
  ["engram stashed", null, null],
  ["engram resumer x", null, null],
  ["echo ok && engram stash --yes x", "ask", "ask"],
  ["git log; engram stash --yes x", "ask", "ask"],
  ["echo hi | engram stash --yes x", "ask", "ask"],
  ["engram stash ls | grep --yes", null, null],
  ["engram stash --yes x > /tmp/x", "ask", "ask"],
  ["sudo --user root engram stash x", "ask", "ask"],
  ["sudo --user=root engram stash x", "ask", "ask"],
  ["sudo -r role engram stash x", "ask", "ask"],
  ["sudo -t type engram stash x", "ask", "ask"],
  ["env --unset FOO engram stash x", "ask", "ask"],
  ["env -P /usr/bin engram stash x", "ask", "ask"],
  ["my-engram stash x", null, "ask"],
  ["engram stash-x", "ask", "ask"],
  ["echo hi > .engram/note.md", "ask", "ask"],
  ["echo hi > .engram/INDEX.md", "ask", "ask"],
  ["echo hi > .engram/PENDING.md", "ask", "ask"],
  ["cat .engram/note.md", null, null],
  [`node ${CAPTURE_SAVE} --scope project --name x`, null, "ask"],
  [`node ${CAPTURE_SAVE} --scope project --name x && ls`, "ask", "ask"],
  [`node ${CAPTURE_SAVE} --scope project --name x > out.txt`, "ask", "ask"],
];

test("guard verdicts derived from the registry match the pinned table on both tool paths", () => {
  for (const [input, bashVerdict, execVerdict] of GUARD_TABLE) {
    assert.equal(verdict("Bash", "command", input), bashVerdict, `Bash: ${input}`);
    assert.equal(verdict("exec", "code", input), execVerdict, `exec: ${input}`);
  }
  for (const [input, bashVerdict, execVerdict] of GUARD_TABLE.filter(([i]) => /resume my-slug$|stash ls$|stash --yes body$/.test(i))) {
    assert.equal(verdict("exec_command", "cmd", input), bashVerdict, `exec_command: ${input}`);
    assert.equal(verdict("functions.exec", "code", input), execVerdict, `functions.exec: ${input}`);
  }
});

test("the registry decides which invocations write the store, subcommands included", () => {
  const writes = (line) => commandWritesStore(line.split(" "));
  for (const line of [
    "resume my-slug", "resume --json --stash-dir=/x my-slug", "stash", "stash --json --yes body", "stash push", "stash prune",
  ]) assert.equal(writes(line), true, line);
  for (const line of [
    "state --json", "config prepare --json", "autotorch-state --json k", "autotorch-root --json", "fit --json --max=9",
    "resume", "resume --help", "fit body", "torch --draft", "stash ls", "stash ls --json --stash-dir=/x", "stash rename a b", "stash rename --json a b", "chain status",
    "add x", "prune x", "rm x", "init", "review --accept 1", "bogus",
  ]) assert.equal(writes(line), false, line);
  assert.equal(commandWritesStore([]), false);
});

test("names with regex-special characters match only themselves in the write decision", () => {
  const odd = [
    { name: "a.c", order: 1000, guard: "write", flags: {} },
    { name: "(open", order: 1002, guard: "write", flags: {} },
  ];
  COMMANDS.push(...odd);
  try {
    assert.equal(commandWritesStore(["a.c"]), true);
    assert.equal(commandWritesStore(["abc"]), false);
    assert.equal(commandWritesStore(["(open"]), true);
  } finally {
    COMMANDS.splice(COMMANDS.length - odd.length, odd.length);
  }
});

test("the commands that declare a guard rule are the ones that write the store", () => {
  assert.deepEqual(COMMANDS.filter((c) => c.guard).map((c) => c.name), ["resume", "stash"]);
});
