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

const WRAPPED_BYPASSES = [
  "sudo git push origin main",
  "sudo -u deploy git push -f",
  "env X=1 git push origin main",
  "env -i X=1 git push -f",
  "X=1 command git push origin main",
  "nohup git push origin main",
  "time git push origin main",
  "nice -n 5 git push origin main",
  "timeout 30 git push origin main",
  "sudo env X=1 nohup git push origin main",
  "bash -c 'git push origin main'",
  "sh -c \"git push -f origin x\"",
  "zsh -lc 'cd repo && git push origin master'",
  "bash -c \"bash -c 'git push origin main'\"",
  "eval 'git push origin main'",
  "xargs git push",
  "echo main | xargs git push origin",
  "xargs -n 1 git push origin",
  "xargs -I {} git push origin {}",
  "gh pr merge",
  "gh pr merge 12 --squash",
  "gh -R owner/repo pr merge 12",
  "sudo gh pr merge 12",
  "bash -c 'gh pr merge 12'",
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
  "sudo git push origin feature-x",
  "env X=1 git push -u origin feature-x",
  "bash -c 'git push origin feature-x'",
  "gh pr view 12",
  "gh pr create --fill",
  "gh -R owner/repo pr list",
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

const onFeature = { currentBranch: () => "feature-x" };
const onMain = { currentBranch: () => "main" };

for (const command of [...FORBIDDEN, ...WRAPPED_BYPASSES]) {
  test(`forbidden: ${JSON.stringify(command)}`, () => {
    const reason = forbiddenPush(command, onFeature);
    assert.equal(typeof reason, "string");
    assert.ok(reason.includes(PARKED_HEADING));
    assert.match(reason, /feature branch/);
  });
}

for (const command of ALLOWED) {
  test(`allowed: ${JSON.stringify(command)}`, () => {
    assert.equal(forbiddenPush(command, onFeature), null);
  });
}

const BARE_PUSHES = ["git push", "git push origin", "git push -u origin", "git push origin HEAD", "sudo git push", "bash -c 'git push'", "git -C /repo push"];

for (const command of BARE_PUSHES) {
  test(`a bare push is refused on main and allowed on a feature branch: ${JSON.stringify(command)}`, () => {
    assert.match(forbiddenPush(command, onMain), /no target branch while on main/);
    assert.equal(forbiddenPush(command, onFeature), null);
  });
}

test("a bare push is refused on master and development, and tags-only or explicit pushes are not", () => {
  assert.match(forbiddenPush("git push", { currentBranch: () => "master" }), /master/);
  assert.match(forbiddenPush("git push", { currentBranch: () => "development" }), /development/);
  assert.equal(forbiddenPush("git push --tags origin", onMain), null);
  assert.equal(forbiddenPush("git push origin feature-x", onMain), null);
  assert.equal(forbiddenPush("git push origin HEAD:feature-x", onMain), null);
  assert.equal(forbiddenPush("git push", { currentBranch: () => null }), null);
});

test("the branch is read from the directory a cd or git -C points at", () => {
  const seen = [];
  const currentBranch = (directory) => (seen.push(directory), "feature-x");
  forbiddenPush("cd /a/b && git push", { cwd: "/start", currentBranch });
  forbiddenPush("git -C /c/d push", { cwd: "/start", currentBranch });
  forbiddenPush("git push", { cwd: "/start", currentBranch });
  assert.deepEqual(seen, ["/a/b", "/c/d", "/start"]);
});

test("the default branch lookup reads the real checkout", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-push-guard-repo-"));
  try {
    spawnSync("git", ["init", "-q", "-b", "main", dir]);
    assert.match(forbiddenPush("git push", { cwd: dir }), /no target branch while on main/);
    assert.match(forbiddenPush(`git -C ${dir} push`, { cwd: tmpdir() }), /while on main/);
    spawnSync("git", ["-C", dir, "checkout", "-q", "-b", "feature-x"]);
    assert.equal(forbiddenPush("git push", { cwd: dir }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
