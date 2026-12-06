import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { forbiddenPush } from "../lib/push-guard.mjs";
import { decide } from "../hooks/chain-cut.mjs";
import { PARKED_HEADING } from "../lib/wait-list.mjs";

const HOOK = resolve(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "chain-cut.mjs");

const FORBIDDEN = [
  "git push -f",
  "git push -uf origin x",
  "git push -vf origin x",
  "git push --force origin x",
  "git push --force-with-lease origin x",
  "git push --mirror",
  "git push --prune origin",
  "git push --all origin",
  "git push origin :feature-x",
  "git push origin --delete x",
  "git push -d origin x",
  "git push origin +x",
  "git push +x origin",
  "git -C /repo push --force origin x",
  "git -c k=v push origin x:main",
  "git --git-dir=/r/.git --no-pager push -f",
  "git --work-tree /r push origin :x",
  "git push origin main",
  "git push origin master",
  "git push origin development",
  "git push origin HEAD:master",
  "git push origin HEAD:main",
  "git push origin feature-x:development",
  "git push origin refs/heads/development",
  "git push origin HEAD:refs/heads/main",
  "cd repo && git push -f",
  "git status; git push origin :x",
  "git add . || git push --mirror",
  "git log | git push -f",
  "git add .\ngit push -f",
  "FOO=1 git push -f",
  "/usr/bin/git push -f",
  "echo $(git push -f)",
];

const ALLOWED = [
  "git push",
  "git push origin feature-x",
  "git push -u origin feature-fix",
  "git push origin HEAD:feature-x",
  "git push --tags origin",
  "git push origin feature-x:feature-y",
  "git push origin refs/heads/feature-x",
  "git push origin maintenance",
  "git -C /repo push origin feature-x",
  "git -c user.name=x push origin feature-x",
  "cd repo && git push -u origin feature-x",
  "git status",
  "git log --oneline",
  "git commit -m 'git push -f'",
  "git branch -d old",
  "git fetch --prune",
  "echo \"git push -f\"",
  "echo 'git push origin main'",
  "grep -r \"git push --force\" docs",
  "",
];

for (const command of FORBIDDEN) {
  test(`forbidden: ${JSON.stringify(command)}`, () => {
    const reason = forbiddenPush(command);
    assert.equal(typeof reason, "string");
    assert.ok(reason.includes(PARKED_HEADING));
    assert.match(reason, /feature branch/);
  });
}

for (const command of ALLOWED) {
  test(`allowed: ${JSON.stringify(command)}`, () => {
    assert.equal(forbiddenPush(command), null);
  });
}

test("a non-string command or an unterminated quote does not crash", () => {
  assert.equal(forbiddenPush(undefined), null);
  assert.equal(forbiddenPush('echo "git push -f'), null);
});

test("the chain-cut hook denies a forbidden push and allows a plain one, whatever the cut", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-push-guard-"));
  try {
    const run = (cut, command) => {
      const result = spawnSync(process.execPath, [HOOK, dir, "1", String(cut)], {
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, transcript_path: join(dir, "missing.jsonl"), session_id: "s" }),
        encoding: "utf8",
      });
      return result.stdout ? JSON.parse(result.stdout) : null;
    };
    for (const cut of [0, 110_000]) {
      const denied = run(cut, "git -C /repo push --force origin main");
      assert.equal(denied.hookSpecificOutput.hookEventName, "PreToolUse");
      assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
      assert.match(denied.hookSpecificOutput.permissionDecisionReason, /feature branch/);
      assert.equal(run(cut, "git push -u origin feature-x"), null);
    }
    assert.equal(decide({ runDir: dir, generation: "1", cut: 0, input: { tool_name: "Read", tool_input: {} } }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
