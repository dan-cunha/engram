import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { forbiddenPush } from "../lib/push-guard.mjs";
import { decide } from "../hooks/chain-cut.mjs";
import { PARKED_HEADING } from "../lib/wait-list.mjs";

const HOOK = resolve(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "chain-cut.mjs");

const at = (branch, extra = {}) => ({ inspect: () => ({ branch, pushDefault: null, upstream: null, remotePushConfigured: false, ...extra }) });
const onFeature = at("feature-x");
const onMain = at("main");

const scratch = [];
after(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function makeRepo(branch, config = {}) {
  const dir = mkdtempSync(join(tmpdir(), "engram-push-guard-repo-"));
  scratch.push(dir);
  spawnSync("git", ["init", "-q", "-b", branch, dir]);
  for (const [key, value] of Object.entries(config)) spawnSync("git", ["-C", dir, "config", key, value]);
  return dir;
}

const quote = (text) => `'${text.replace(/'/g, `'\\''`)}'`;

function assertRefused(command, options = onFeature, pattern = /feature branch/) {
  const reason = forbiddenPush(command, options);
  assert.equal(typeof reason, "string", `expected a refusal for ${JSON.stringify(command)}`);
  assert.ok(reason.includes(PARKED_HEADING));
  assert.match(reason, pattern);
}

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
  "git push origin heads/feature-x",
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
  "git branch -d old",
  "git fetch --prune",
  "",
];

for (const command of [...FORBIDDEN, ...WRAPPED_BYPASSES]) {
  test(`forbidden: ${JSON.stringify(command)}`, () => assertRefused(command));
}

for (const command of ALLOWED) {
  test(`allowed: ${JSON.stringify(command)}`, () => assert.equal(forbiddenPush(command, onFeature), null));
}

const MUST_STAY_ALLOWED = [
  `git commit -m "fix: git push origin main now refused"`,
  `git commit -m 'document git push origin main'`,
  `git commit -m "$(cat <<'EOF'\nfeat: x\n\nnever run git push origin main by hand\nEOF\n)"`,
  `git commit -m "$(cat <<EOF\nfeat: x\ngit push origin main\nEOF\n)"`,
  "git commit -m 'git push -f'",
  "echo \"git push -f\"",
  "echo 'git push origin main'",
  "echo gh pr merge",
  "grep -r \"git push --force\" docs",
  "grep -n 'gh pr merge' notes.md",
  "printf '%s\\n' 'git push origin main'",
  "git push -u origin HEAD",
  "git push --set-upstream origin HEAD",
  "timeout 5 git push origin HEAD",
  "timeout -s KILL 5 git push -u origin feature-x",
  "git push -o ci.skip origin feature-x",
  "git push -o main origin feature-x",
  "git push origin feature-x 2>&1 | tee main.log",
  "git push origin HEAD 2>&1 | tee main.log",
  "cat > notes.txt <<'EOF'\nrun gh pr merge later\ngh pr merge 12\nEOF",
  "cat > notes.txt <<EOF\ngit push origin main\nEOF",
  "cat <<'EOF' >> notes.md\ngit push origin main\nEOF\ngit status",
  "cat > notes.txt <<-EOF\n\tgit push origin main\n\tEOF",
  "git status && echo done # git push origin main",
];

for (const command of MUST_STAY_ALLOWED) {
  test(`must stay allowed: ${JSON.stringify(command)}`, () => assert.equal(forbiddenPush(command, onFeature), null));
}

const BARE_PUSHES = ["git push", "git push origin", "git push -u origin", "git push origin HEAD", "sudo git push", "bash -c 'git push'", "git -C /repo push", "git push origin @"];

for (const command of BARE_PUSHES) {
  test(`a bare push is refused on main and allowed on a feature branch: ${JSON.stringify(command)}`, () => {
    assertRefused(command, onMain, /no target branch while on main/);
    assert.equal(forbiddenPush(command, onFeature), null);
  });
}

test("a bare push is refused on master and development, and tags-only or explicit pushes are not", () => {
  assert.match(forbiddenPush("git push", at("master")), /master/);
  assert.match(forbiddenPush("git push", at("development")), /development/);
  assert.equal(forbiddenPush("git push --tags origin", onMain), null);
  assert.equal(forbiddenPush("git push origin feature-x", onMain), null);
  assert.equal(forbiddenPush("git push origin HEAD:feature-x", onMain), null);
});

const BYPASSES = {
  "1 a refspec built by a shell expansion": [
    'git push -u origin "$(git rev-parse --abbrev-ref HEAD)"',
    "git push origin `git rev-parse --abbrev-ref HEAD`",
    "b=main; git push origin $b",
    'git push origin "$BRANCH"',
    "git push origin ${b}",
    "git push origin refs/heads/*:refs/heads/*",
    "git push origin 'refs/heads/*'",
    "git push origin {main,feature-x}",
    "git push $remote feature-x",
  ],
  "5 wrapper spellings": [
    "bash -c -- 'git push origin main'",
    "bash -c $'git push origin main'",
    "bash -c $'git pu\\x73h origin main'",
    "exec -a n git push origin main",
    "env -S 'git push origin main'",
    "env -Sgit push origin main",
    "echo x | xargs -i git push origin main",
    "bash -o pipefail -c 'git push origin main'",
    "sh -ec 'git push origin main'",
    "eval git push origin main",
    "command -p git push origin main",
    "ssh host git push origin main",
    "python3 -c \"import os; os.system('git push origin main')\"",
    "watch 'git push origin main'",
  ],
  "8 command substitution inside quotes": [
    'echo "$(git push origin main)"',
    'echo "`git push origin main`"',
    'x="$(git push origin main 2>&1)"',
    'git commit -m "$(git push origin main)"',
    "echo <(git push origin main)",
    'printf "%s" "$(echo $(git push -f))"',
  ],
  "9 destination spelled heads/": ["git push origin feature:heads/main", "git push origin heads/main", "git push origin HEAD:heads/master", "git push origin refs/heads/heads/main:heads/development"],
  "10 push after a keyword or in an indirect runner": [
    "if true; then git push origin main; fi",
    "for r in a; do git push -f; done",
    "! git push origin main",
    "true && { git push origin main; }",
    "while true; do git push origin main; done",
    "case x in x) git push origin main;; esac",
    "find . -maxdepth 0 -exec git push origin main \\;",
    "find . -exec git push {} +",
    "echo 'git push origin main' | bash",
    "echo 'git push origin main' | sh -s",
    "printf 'git push origin main' | sudo bash",
    "bash <<EOF\ngit push origin main\nEOF",
    "bash <<< 'git push origin main'",
    "cat <<'EOF' | bash\ngit push origin main\nEOF",
    "cat <<EOF\n$(git push origin main)\nEOF",
    "alias gp='git push origin main'",
    "git -c alias.p=push p origin main",
    "cmd='git push origin main'; $cmd",
    'cmd="git push origin feature-x"; eval "$cmd"',
    "git push origin feature-x; $RUNNER",
  ],
};

for (const [item, commands] of Object.entries(BYPASSES)) {
  for (const command of commands) {
    test(`item ${item}: ${JSON.stringify(command)}`, () => assertRefused(command));
  }
}

test("item 1 and 5: a refusal for an unresolvable push says how to make it verifiable", () => {
  assert.match(forbiddenPush("b=main; git push origin $b", onFeature), /could not be verified.*git push origin <your-feature-branch>/s);
});

test("item 2: --tags only exempts a push with no branch refspec", () => {
  assertRefused("git push --tags origin HEAD", onMain, /while on main/);
  assertRefused("git push --tags origin main");
  assertRefused("git push --follow-tags", onMain, /while on main/);
  assert.equal(forbiddenPush("git push --tags", onMain), null);
  assert.equal(forbiddenPush("git push --tags origin HEAD", onFeature), null);
});

test("item 3: a cd the guard cannot resolve, and a failed branch lookup, refuse a push that needs the branch", () => {
  const feature = makeRepo("feature-x");
  for (const command of ["cd ~/proj && git push", "cd $HOME && git push", "cd - && git push", "cd && git push", "pushd ~ && git push", "popd && git push", "cd /does/not/exist && git push", `cd ${feature}/missing; git push`, "cd \"$(pwd)\" && git push"]) {
    assertRefused(command, { cwd: feature });
  }
  assertRefused("git push", { cwd: makeRepo("feature-x"), inspect: () => null });
  assertRefused("git push", { cwd: tmpdir() });
  assertRefused("git push", { inspect: () => ({ branch: null }) }, /detached/);
  assert.equal(forbiddenPush(`cd -- ${feature} && git push`, { cwd: tmpdir() }), null);
  assert.equal(forbiddenPush(`cd -P ${feature} && git push`, { cwd: tmpdir() }), null);
  assert.equal(forbiddenPush(`pushd ${feature} >/dev/null && git push`, { cwd: tmpdir() }), null);
  assert.equal(forbiddenPush("cd ~/proj && git push origin feature-x", onFeature), null);
});

test("item 4: a cd inside a nested shell is honoured and one inside a subshell does not leak", () => {
  const main = makeRepo("main");
  const feature = makeRepo("feature-x");
  assertRefused(`bash -c ${quote(`cd ${main} && git push`)}`, { cwd: feature }, /while on main/);
  assertRefused(`eval ${quote(`cd ${main} && git push`)}`, { cwd: feature }, /while on main/);
  assert.equal(forbiddenPush(`bash -c ${quote(`cd ${feature} && git push`)}`, { cwd: main }), null);
  assertRefused(`(cd ${feature} && git status); git push`, { cwd: main }, /while on main/);
  assertRefused(`cd ${feature} | cat; git push`, { cwd: main }, /while on main/);
  assertRefused(`cd ${feature} & git push`, { cwd: main }, /while on main/);
  assert.equal(forbiddenPush(`cd ${feature} && git push`, { cwd: main }), null);
  assert.equal(forbiddenPush(`{ cd ${feature}; git push; }`, { cwd: main }), null);
  assert.equal(forbiddenPush(`echo $(cd ${main}); git push`, { cwd: feature }), null);
});

test("item 6: the chain-cut hook looks the branch up in the tool call's cwd", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-push-guard-"));
  scratch.push(dir);
  const run = (cwd, command) => {
    const result = spawnSync(process.execPath, [HOOK, dir, "1", "0"], {
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd, transcript_path: join(dir, "missing.jsonl"), session_id: "s" }),
      encoding: "utf8",
    });
    return result.stdout ? JSON.parse(result.stdout) : null;
  };
  const main = makeRepo("main");
  const feature = makeRepo("feature-x");
  const denied = run(main, "git push");
  assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /while on main/);
  assert.equal(run(feature, "git push"), null);
  assert.equal(run(feature, "git push -u origin HEAD"), null);
  assert.equal(decide({ runDir: dir, generation: "1", cut: 0, input: { tool_name: "Bash", tool_input: { command: "git push" }, cwd: main } }).hookSpecificOutput.permissionDecision, "deny");
});

test("item 7: a bare push is refused when push.default or the upstream can send it to a protected branch", () => {
  const tracking = { "branch.feature-x.remote": "origin", "branch.feature-x.merge": "refs/heads/main" };
  const upstreamMain = makeRepo("feature-x", { ...tracking, "push.default": "upstream" });
  assertRefused("git push", { cwd: upstreamMain }, /upstream branch main/);
  assertRefused("git push origin", { cwd: upstreamMain }, /upstream branch main/);
  const trackingMain = makeRepo("feature-x", { ...tracking, "push.default": "tracking" });
  assertRefused("git push", { cwd: trackingMain }, /upstream branch main/);
  const viaFlag = makeRepo("feature-x", tracking);
  assertRefused("git -c push.default=upstream push", { cwd: viaFlag }, /upstream branch main/);
  assert.equal(forbiddenPush("git push", { cwd: viaFlag }), null);
  assert.equal(forbiddenPush("git push origin HEAD", { cwd: upstreamMain }), null);
  assert.equal(forbiddenPush("git push origin feature-x", { cwd: upstreamMain }), null);
  const noUpstream = makeRepo("feature-x", { "push.default": "upstream" });
  assertRefused("git push", { cwd: noUpstream }, /no known upstream/);
  assertRefused("git push", { cwd: makeRepo("feature-x", { "push.default": "matching" }) }, /push.default=matching/);
  assertRefused("git push", { cwd: makeRepo("feature-x", { "remote.origin.push": "refs/heads/*:refs/heads/main" }) }, /remote.<name>.push/);
  assert.equal(forbiddenPush("git push", { cwd: makeRepo("feature-x", { "push.default": "current" }) }), null);
});

test("item 7: stacked -C options are resolved one after another", () => {
  const seen = [];
  const inspect = (directory) => (seen.push(directory), { branch: "feature-x" });
  forbiddenPush("git -C /a -C b push", { cwd: "/start", inspect });
  forbiddenPush("git -C /a -C ../c push", { cwd: "/start", inspect });
  forbiddenPush("git -C rel push", { cwd: "/start", inspect });
  assert.deepEqual(seen, ["/a/b", "/c", "/start/rel"]);
  assertRefused("git -C $dir push", onFeature, /could not be verified/);
  assertRefused("git -C ~/x push", onFeature, /could not be verified/);
  assertRefused("git --git-dir=/r/.git push", onFeature, /could not be verified/);
  assertRefused("GIT_DIR=/r/.git git push", onFeature, /could not be verified/);
  assertRefused("env -C /somewhere git push", onFeature, /could not be verified/);
  assertRefused("ssh host git push", onFeature, /could not be verified/);
  assertRefused("find . -exec git push {} +", onFeature, /xargs or find -exec/);
});

test("item 11: wrappers or nested shells beyond the depth limit are refused, not ignored", () => {
  assertRefused(`${"sudo ".repeat(9)}git push origin feature-x`, onFeature, /could not be verified/);
  assert.equal(forbiddenPush(`${"sudo ".repeat(6)}git push origin feature-x`, onFeature), null);
  const nest = (depth, inner) => (depth === 0 ? inner : nest(depth - 1, `bash -c ${quote(inner)}`));
  assertRefused(nest(9, "git push origin feature-x"), onFeature, /could not be verified/);
  assertRefused(nest(9, "git push origin main"));
  assert.equal(forbiddenPush(nest(3, "git push origin feature-x"), onFeature), null);
  assertRefused(nest(3, "git push origin main"));
});

test("item 12: heredoc bodies are data unless something executes them, and an unquoted body is still expanded", () => {
  assert.equal(forbiddenPush("cat > notes.txt <<'EOF'\nrun gh pr merge later\ngh pr merge 12\nEOF", onFeature), null);
  assert.equal(forbiddenPush("cat > notes.txt <<EOF\ngit push origin main\nEOF", onFeature), null);
  assert.equal(forbiddenPush("tee notes.txt <<EOF >/dev/null\ngh pr merge 1\nEOF\ngit push origin feature-x", onFeature), null);
  assertRefused("cat > notes.txt <<EOF\n`git push origin main`\nEOF");
  assertRefused("cat > notes.txt <<EOF\n$(gh pr merge 12)\nEOF");
  assertRefused("cat > notes.txt <<'EOF'\nx\nEOF\ngh pr merge 12");
});

test("item 13: a trailing comment, a redirect target and a remote named main are not the destination", () => {
  for (const command of ["git push origin feature-x # to main", "git push origin feature-x > main", "git push origin feature-x >> main", "git push origin feature-x 2> main", "git push origin feature-x &> main", "git push main feature-x", "git push main", "git push -u main HEAD", "git push origin feature-x 1>main"]) {
    assert.equal(forbiddenPush(command, onFeature), null, command);
  }
  assertRefused("git push origin main # feature-x");
  assertRefused("git push main main");
});

test("a bare push on a feature branch with no upstream or push.default still works in a real checkout", () => {
  const feature = makeRepo("feature-x");
  const main = makeRepo("main");
  assert.equal(forbiddenPush("git push", { cwd: feature }), null);
  assert.equal(forbiddenPush(`git -C ${feature} push`, { cwd: main }), null);
  assert.match(forbiddenPush("git push", { cwd: main }), /no target branch while on main/);
  assert.match(forbiddenPush(`git -C ${main} push`, { cwd: tmpdir() }), /while on main/);
  const parent = mkdtempSync(join(tmpdir(), "engram-push-guard-parent-"));
  scratch.push(parent);
  mkdirSync(join(parent, "child"));
  spawnSync("git", ["init", "-q", "-b", "main", join(parent, "child")]);
  assert.match(forbiddenPush(`git -C ${parent} -C child push`, { cwd: feature }), /while on main/);
});

test("a non-string command or an unterminated quote does not crash", () => {
  assert.equal(forbiddenPush(undefined), null);
  assert.equal(forbiddenPush('echo "git push -f'), null);
  assertRefused("git push origin main 'unterminated");
  assertRefused('echo "$(git push origin main');
});

test("the chain-cut hook denies a forbidden push and allows a plain one, whatever the cut", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-push-guard-"));
  scratch.push(dir);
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
});
