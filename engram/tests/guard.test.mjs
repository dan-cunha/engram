// engram store-write guard tests. Spawns hooks/guard.mjs with a PreToolUse event on
// stdin and asserts the permissionDecision it emits (or silence = allow).
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir, availableParallelism } from "node:os";

const SAVE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "skills", "capture", "save.mjs");
const GUARD = resolve(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "guard.mjs");

// The emitted permissionDecision, or null when the guard stays silent (defers → allow).
function decide(ev, extraEnv) {
  const out = execFileSync(process.execPath, [GUARD], {
    input: JSON.stringify(ev),
    env: { ...process.env, ...(extraEnv || {}) },
    encoding: "utf8",
  }).trim();
  return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : null;
}

const MAX_CONCURRENT_GUARDS = Math.max(2, Math.floor(availableParallelism() / 2));
const GUARD_TIMEOUT_MS = 15_000;
let runningGuards = 0;
const queuedGuards = [];

function acquireGuardSlot() {
  if (runningGuards < MAX_CONCURRENT_GUARDS) {
    runningGuards++;
    return Promise.resolve();
  }
  return new Promise((release) => queuedGuards.push(release));
}

function releaseGuardSlot() {
  const next = queuedGuards.shift();
  if (next) next();
  else runningGuards--;
}

async function decideAsync(ev, extraEnv) {
  await acquireGuardSlot();
  const input = JSON.stringify(ev);
  const row = input.length > 300 ? `${input.slice(0, 300)}...` : input;
  try {
    const out = await new Promise((resolveOut, reject) => {
      const child = spawn(process.execPath, [GUARD], {
        env: { ...process.env, ...(extraEnv || {}) },
        stdio: ["pipe", "pipe", "inherit"],
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`guard hung for ${GUARD_TIMEOUT_MS} ms on ${row}`));
      }, GUARD_TIMEOUT_MS);
      let stdout = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stdin.on("error", () => {});
      child.on("error", (err) => { clearTimeout(timer); reject(err); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolveOut(stdout.trim());
        else reject(new Error(`guard exited ${code} on ${row}`));
      });
      child.stdin.end(input);
    });
    return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : null;
  } finally {
    releaseGuardSlot();
  }
}

async function settleAll(promises) {
  const results = await Promise.allSettled(promises);
  const failures = results.filter((r) => r.status === "rejected").map((r) => r.reason?.message ?? String(r.reason));
  if (failures.length) throw new Error(`${failures.length} of ${results.length} rows failed:\n${failures.join("\n")}`);
}

function reasonOf(ev, extraEnv) {
  const out = execFileSync(process.execPath, [GUARD], {
    input: JSON.stringify(ev),
    env: { ...process.env, ...(extraEnv || {}) },
    encoding: "utf8",
  }).trim();
  return out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason : null;
}

const write = (file_path) => ({ tool_name: "Write", tool_input: { file_path } });
const edit = (file_path) => ({ tool_name: "Edit", tool_input: { file_path } });
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });

test("Write into a project .engram store (non-record) → ask", () => {
  assert.equal(decide(write("/home/x/proj/.engram/config.json")), "ask");
  assert.equal(decide(write("/home/x/proj/.engram/PENDING")), "ask");
  assert.equal(decide(write("/home/x/proj/.engram/stash/torch.md")), "ask");
  assert.equal(decide(write("/home/x/proj/.engram/history/foo.20261007T000000Z.md")), "ask");
});

test("Write outside any store → allow (silent)", () => {
  assert.equal(decide(write("/home/x/proj/src/index.js")), null);
});

test("global store (CLAUDE_CONFIG_DIR) is guarded by prefix, not the .engram pattern", () => {
  assert.equal(decide(edit("/tmp/cfg/engram/stash-index.json"), { CLAUDE_CONFIG_DIR: "/tmp/cfg" }), "ask");
  assert.equal(decide(edit("/tmp/cfg/engram/history/identity.20261007T000000Z.md"), { CLAUDE_CONFIG_DIR: "/tmp/cfg" }), "ask");
  assert.equal(decide(edit("/tmp/cfg/other/note.md"), { CLAUDE_CONFIG_DIR: "/tmp/cfg" }), null);
});

test("Bash `engram stash` gated; read subcommands pass", () => {
  assert.equal(decide(bash('engram stash --yes "x"')), "ask");
  assert.equal(decide(bash("engram fit body")), null);
  assert.equal(decide(bash("engram fit body && engram stash ls")), null);
});

test("Bash `dashboard stash` and `dashboard resume` are gated exactly like the engram spellings", () => {
  assert.equal(decide(bash('dashboard stash --yes "x"')), "ask");
  assert.equal(decide(bash("dashboard resume my-slug")), "ask");
  assert.equal(decide(bash("cd /x && /usr/local/bin/dashboard stash --yes x")), "ask");
  assert.equal(decide(bash("dashboard stash ls")), null);
  assert.equal(decide(bash("dashboard resume")), null);
  assert.equal(decide(bash("dashboard dashboard --no-open")), null);
  assert.equal(decide(bash("dashboard api /api/ping")), null);
  assert.equal(decide(bash("dashboard state --json")), null);
  assert.equal(decide(bash("my-dashboard stash --yes x")), null);
});

test("engram write subcommands match only at command position", () => {
  // real invocations at a command boundary → gated
  assert.equal(decide(bash("cd /x && engram stash --yes x")), "ask");
  assert.equal(decide(bash("echo done; engram resume old")), "ask");
  assert.equal(decide(bash("x=$(engram stash --yes x)")), "ask");
  assert.equal(decide(bash("false | engram stash push")), "ask");
  // a mere mention in a quoted arg / commit message → NOT gated
  assert.equal(decide(bash('git commit -m "route engram stash through the guard"')), null);
  assert.equal(decide(bash('echo "engram stash foo"')), null);
  assert.equal(decide(bash("grep 'engram stash' notes.md")), null);
});

test("Bash `engram stash` gated except ls/rename", () => {
  assert.equal(decide(bash("engram stash push")), "ask");
  assert.equal(decide(bash("engram stash ls")), null);
  assert.equal(decide(bash("engram stash rename a b")), null);
});

const TOOL_PATHS = [
  ["Bash", (c) => bash(c)],
  ["exec_command", (c) => ({ tool_name: "exec_command", tool_input: { cmd: c } })],
  ["exec", (c) => ({ tool_name: "exec", tool_input: { code: `await tools.exec_command({cmd: ${JSON.stringify(c)}});` } })],
];

function assertOnEveryToolPath(command, expected, paths = TOOL_PATHS) {
  return settleAll(paths.map(async ([path, event]) => {
    assert.equal(await decideAsync(event(command)), expected, `${path}: ${command}`);
  }));
}

async function assertOnEveryToolPathFor(commands, expected, paths) {
  await settleAll(commands.map((command) => assertOnEveryToolPath(command, expected, paths)));
}

const assertOnShellPathsFor = (commands, expected) => assertOnEveryToolPathFor(commands, expected, TOOL_PATHS.slice(0, 2));

test("every writing engram invocation is gated on the Bash and exec tool paths", async () => {
  await assertOnEveryToolPathFor([
    "engram resume my-slug",
    "engram resume 'my slug'",
    "engram stash --yes body",
    "engram stash prune",
    "dashboard resume my-slug",
    "dashboard stash --yes body",
  ], "ask");
});

test("a read-only engram invocation gets the same verdict on the Bash and exec tool paths", async () => {
  await assertOnEveryToolPathFor([
    "engram stash ls",
    "engram stash ls --all",
    "engram stash rename a b",
    "engram resume",
    "engram fit body",
    "engram chain status",
    "dashboard stash ls",
    "dashboard resume",
    "dashboard state --json",
  ], null);
});

const WRAPPERS = [
  "sudo",
  "sudo -u root",
  "sudo -E",
  "env",
  "env FOO=1",
  "env -u BAR FOO=1",
  "command",
  "nohup",
  "time",
  "time -p",
  "FOO=1",
  "FOO=1 BAR=2",
  "sudo env FOO=1 nohup time",
];
const BINARIES = ["engram", "/usr/local/bin/engram", "./bin/engram", "../engram", "bin/engram"];

test("a wrapped writing engram invocation is gated exactly like the bare one", async () => {
  const commands = [];
  for (const wrapper of WRAPPERS) {
    for (const binary of BINARIES) {
      for (const args of ["stash --yes x", "resume my-slug", "stash push"]) {
        commands.push(`${wrapper} ${binary} ${args}`);
      }
    }
  }
  for (const binary of BINARIES.slice(1)) commands.push(`${binary} stash --yes x`);
  commands.push("echo ok && sudo engram stash --yes x", "x=$(env FOO=1 engram resume my-slug)");
  await assertOnEveryToolPathFor(commands, "ask");
});

test("a wrapped read-only engram invocation passes like the bare one", async () => {
  const commands = [];
  for (const wrapper of WRAPPERS) {
    for (const binary of BINARIES) {
      for (const args of ["stash ls", "resume"]) {
        commands.push(`${wrapper} ${binary} ${args}`);
      }
    }
  }
  await assertOnEveryToolPathFor(commands, null);
});

test("a wrapper word or engram path that is only mentioned, or does not run engram, is not gated on Bash", () => {
  assert.equal(decide(bash('echo "sudo engram stash --yes x"')), null);
  assert.equal(decide(bash("grep 'env FOO=1 engram resume x' notes.md")), null);
  assert.equal(decide(bash("sudo ls /usr/local/bin/engram")), null);
  assert.equal(decide(bash("sudo cat engram stash")), null);
  assert.equal(decide(bash("my-engram stash --yes x")), null);
  assert.equal(decide(bash("sudo my-engram resume my-slug")), null);
  assert.equal(decide(bash("env FOO=1 engram")), null);
});

test("shell quotes around a flag token do not change the verdict", async () => {
  await settleAll([
    assertOnEveryToolPath("engram resume '--help'", null),
    assertOnEveryToolPath('engram resume "--json"', null),
    assertOnEveryToolPath('engram resume "--json" my-slug', "ask"),
  ]);
});

test("a large multi-line command with no engram invocation is decided quickly", () => {
  const body = Array.from({ length: 15000 }, (_, i) => `    result_${i} = compute(alpha, beta) + (gamma) \`delta\``).join("\n");
  const command = `cat <<EOF\n${body}\nEOF`;
  assert.ok(command.length > 600_000);
  const started = Date.now();
  assert.equal(decide(bash(command)), null);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test("resume with any argument that is not a --flag or -h is gated, dash-leading slugs included", async () => {
  await settleAll([
    assertOnEveryToolPathFor(["engram resume -", "engram resume -auth", "engram resume -- x", "engram resume -h x"], "ask"),
    assertOnEveryToolPathFor(["engram resume -h", "engram resume --help"], null),
  ]);
});

test("wrapper options that take a value never leave the value in the binary slot", async () => {
  const checks = [];
  for (const wrapper of [
    "sudo --user root", "sudo --user=root", "sudo --group wheel", "sudo --chdir /tmp", "sudo --role r", "sudo --type t",
    "sudo -r role", "sudo -t type", "sudo -r role -t type -u root",
    "env --unset FOO", "env --unset=FOO", "env --chdir /tmp", "env --split-string x", "env -P /usr/bin", "env -i -P /usr/bin FOO=1",
    "time --format x", "time --output /tmp/x",
  ]) {
    for (const binary of BINARIES.slice(0, 2)) {
      checks.push(
        assertOnEveryToolPath(`${wrapper} ${binary} stash --yes x`, "ask"),
        assertOnEveryToolPath(`${wrapper} ${binary} resume`, null),
      );
    }
  }
  await settleAll(checks);
});

test("a bare read-only resume passes when a redirection, comment or later line follows it", async () => {
  const checks = [];
  for (const command of [
    "engram resume 2>/dev/null",
    "engram resume > /tmp/x",
    "engram resume >/tmp/x",
    "engram resume >> /tmp/x",
    "engram resume 2>&1",
    "engram resume < /tmp/x",
    "engram resume # list",
    "engram resume\ngit status",
    "engram resume 2>&1 | cat",
  ]) {
    checks.push(
      decideAsync(bash(command)).then((verdict) => assert.equal(verdict, null, `Bash: ${command}`)),
      decideAsync({ tool_name: "exec", tool_input: { code: command } }).then((verdict) => assert.equal(verdict, null, `exec: ${command}`)),
    );
  }
  checks.push(
    decideAsync({ tool_name: "exec", tool_input: { code: 'run({cmd: "engram resume", timeout: 5})' } }).then((v) => assert.equal(v, null)),
    decideAsync({ tool_name: "exec", tool_input: { code: "// engram resume lists stashes\nrun({cmd: 'ls'})" } }).then((v) => assert.equal(v, null)),
    assertOnEveryToolPathFor(["engram resume my-slug 2>/dev/null", "engram resume 2>/dev/null my-slug", "engram stash --yes x > /tmp/x"], "ask"),
  );
  await settleAll(checks);
});

test("a quoted heredoc body is data, not commands", () => {
  const torch = [
    "engram fit <<'TORCH'",
    "# resume the loader work",
    "## Where  repos/x@main · .engram/stash/prior.md",
    "## Traps  promoted via `engram stash --yes` — output > /tmp/x",
    "TORCH",
  ].join("\n");
  assert.equal(decide(bash(torch)), null);
  // the opening command sits outside the stripped body, so its own gate still fires
  assert.equal(decide(bash(`engram stash --yes <<'TORCH'\nengram stash x\nTORCH`)), "ask");
  assert.equal(decide(bash(`engram fit <<"T"\nengram stash --yes x\nT`)), null);
  // an UNquoted heredoc expands, so its body is not stripped
  assert.equal(decide(bash("engram fit <<TORCH\nengram stash --yes x\nTORCH")), "ask");
});

test("Bash redirect/tee/cp/sed into a non-record store path → ask", () => {
  assert.equal(decide(bash("echo hi > /home/x/proj/.engram/PENDING")), "ask");
  assert.equal(decide(bash("cp a.md /home/x/proj/.engram/stash/b.md")), "ask");
  assert.equal(decide(bash("sed -i s/a/b/ /home/x/.engram/config.json")), "ask");
});

test("Bash plain read of a store path → allow", () => {
  assert.equal(decide(bash("cat /home/x/proj/.engram/note.md")), null);
  assert.equal(decide(bash("grep foo /home/x/proj/.engram/list.md")), null);
});

test("only a command that writes into the store asks; reads and unrelated later commands pass", () => {
  for (const command of [
    "cat .engram/INDEX.md > /tmp/x",
    "cat ~/.claude/engram/INDEX.md >> /tmp/x 2>&1",
    "ls .engram && node -v",
    "ls .engram; rm /tmp/scratch",
    "cp -r .engram /tmp/backup",
    "cd .engram && cat INDEX.md > /tmp/x",
    "cd /tmp && rm x && cat .engram/INDEX.md",
    `grep -c "a; b" .engram/INDEX.md | tee /tmp/count`,
  ]) assert.equal(decide(bash(command)), null, command);
  for (const command of [
    "cat a > .engram/x",
    "cat a 2>&1 >> ~/.claude/engram/x",
    "ls && echo hi > .engram/stash/x.md",
    "cp a.md .engram/b.md",
    "cd .engram && rm x",
    "cat .engram/INDEX.md | tee .engram/copy",
    `node -e "const p='.engram/x'; require('fs').writeFileSync(p,'')"`,
  ]) assert.equal(decide(bash(command)), "ask", command);
});

test("a write the guard cannot trace to a path still asks when a store is named anywhere", () => {
  for (const command of [
    "cd .engram && echo x > config.json",
    "cd .engram && echo x > note.md",
    "cd ~/.claude/engram && cat > PENDING.md",
    "cd ~/.claude; cd engram; rm config.json",
    'echo x > "$HOME"/.claude/engram/config.json',
    'echo x > "$PWD"/.engram/config.json',
    "d=.engram; rm $d/config.json",
    'for f in .engram/history/*; do rm "$f"; done',
    "find .engram/history -type f | xargs rm",
    "(cd .engram; rm config.json)",
    "(cd .engram && rm config.json)",
    "{ cd .engram; rm config.json; }",
    "if cd .engram; then rm x; fi",
    "python3 - <<EOF\np = '.engram/config.json'\nf = open(p, 'w')\nEOF",
    "cp -t .engram/history a b",
    "cp a .engram/config.json # note",
    "echo x >| .engram/config.json",
    "echo x >& .engram/log",
    'echo "$(rm .engram/x)"',
    'bash -c "rm .engram/x"',
  ]) assert.equal(decide(bash(command)), "ask", command);
  for (const command of [
    "cd .engram && cp INDEX.md /tmp/x",
    "pushd .engram; popd; rm /tmp/x",
    "ls .engram && node -v",
  ]) assert.equal(decide(bash(command)), null, command);
  assert.equal(decide({ tool_name: "exec", tool_input: {
    code: 'const r = await tools.exec_command({cmd: "cd /p && cp a.json .engram/config.json"});\nconsole.log(r.output);',
  } }), "ask");
});

test("the ask reason for a command names records, stash and the unknowable correctly", () => {
  assert.match(reasonOf(bash("cd .engram && rm note.md")), /memory records are saved/);
  assert.match(reasonOf(bash("cd .engram/stash && rm x.md")), /torch stash/);
  assert.doesNotMatch(reasonOf(bash("rm -rf .engram")), /not a memory record/);
});

test("an engram/torch command asks when no torch library can be found", async () => {
  const empty = mkdtempSync(join(tmpdir(), "guard-no-torch-"));
  try {
    const { importHandoffCommands } = await import("../lib/torch-forward.mjs");
    assert.equal((await importHandoffCommands({ env: {}, pluginRoot: empty, configHome: empty })).unloadable, true);
  } finally { rmSync(empty, { recursive: true, force: true }); }
});

test("the ask reason names what is being written", () => {
  const stash = /torch stash/;
  assert.match(reasonOf(bash("engram stash --yes x")), stash);
  assert.match(reasonOf(bash("echo hi > .engram/stash/x.md")), stash);
  assert.match(reasonOf(write("/home/x/proj/.engram/stash/torch.md")), stash);
  assert.doesNotMatch(reasonOf(bash("echo hi > .engram/config.json")), stash);
  assert.doesNotMatch(reasonOf(write("/home/x/proj/.engram/config.json")), stash);
  assert.match(reasonOf(bash("echo hi > .engram/INDEX.md")), /memory records/);
});

test("a torch library that will not load asks for engram/torch commands it cannot classify", (t) => {
  const torchRoot = mkdtempSync(join(tmpdir(), "guard-torch-"));
  t.after(() => rmSync(torchRoot, { recursive: true, force: true }));
  mkdirSync(join(torchRoot, "lib"));
  writeFileSync(join(torchRoot, "lib", "cli.mjs"), "");
  writeFileSync(join(torchRoot, "lib", "commands.mjs"), "export const handoffCommands = (");
  const broken = { TORCH_CLI: join(torchRoot, "lib", "cli.mjs") };
  assert.equal(decide(bash("engram stash --yes x"), broken), "ask");
  assert.match(reasonOf(bash("engram stash --yes x"), broken), /failed to load/);
  assert.equal(decide(bash("cd /x && torch resume my-slug"), broken), "ask");
  assert.equal(decide(bash("dashboard stash --yes x"), broken), "ask");
  assert.equal(decide(bash("dashboard resume my-slug"), broken), "ask");
  assert.equal(decide(bash("dashboard dashboard --no-open"), broken), null);
  assert.equal(decide(bash("dashboard state --json"), broken), null);
  assert.equal(decide(bash("dashboard chain status"), broken), null);
  assert.equal(decide(bash("engram dashboard"), broken), "ask");
  assert.equal(decide(bash("ls .engram && node -v"), broken), null);
  assert.equal(decide(bash('echo "engram stash --yes x"'), broken), null);
});

test("a sibling path that merely starts with the store name is not the store", () => {
  const cfg = { CLAUDE_CONFIG_DIR: "/tmp/cfg" };
  assert.equal(decide(bash('ls -la ~/.claude/engram-torch-pending/ 2>&1; tail -20 ~/logs/app.log; grep -rn "log\\|appendFile" ~/.claude/plugins/local-src/engram/hooks/torch-autoclear.mjs')), null);
  assert.equal(decide(bash('/bin/ls -la ~/.claude/engram-torch-pending/; grep -nE "log|appendFile|writeFile|skip|reason" ~/.claude/plugins/local-src/engram/hooks/torch-autoclear.mjs')), null);
  assert.equal(decide(bash("cat ~/.claude/engram-torch-pending/x.json")), null);
  assert.equal(decide(bash("echo hi > ~/.claude/engram-foo/x")), null);
  assert.equal(decide(bash("echo hi > $HOME/.claude/engram-foo/x")), null);
  assert.equal(decide(bash("echo hi > /tmp/cfg/engram-foo/x"), cfg), null);
  assert.equal(decide(bash("rm /home/x/proj/.engram-foo/x"), cfg), null);
  assert.equal(decide(bash("rm /home/x/proj/.engram.bak"), cfg), null);
});

test("the store root itself and its children still escalate", () => {
  const cfg = { CLAUDE_CONFIG_DIR: "/tmp/cfg" };
  assert.equal(decide(bash("echo hi > ~/.claude/engram/x")), "ask");
  assert.equal(decide(bash("rm ~/.claude/engram")), "ask");
  assert.equal(decide(bash("rm -rf $HOME/.claude/engram;")), "ask");
  assert.equal(decide(bash("rm -rf /tmp/cfg/engram"), cfg), "ask");
  assert.equal(decide(bash("rm -rf '/tmp/cfg/engram'"), cfg), "ask");
  assert.equal(decide(bash("rm -rf .engram")), "ask");
  assert.equal(decide(bash("rm -rf .engram/x")), "ask");
  assert.equal(decide(bash(`node -e "fs.writeFileSync('.engram/x.md','')"`)), "ask");
});

test("globs, braces, lists and other store-root spellings still escalate", () => {
  const cfg = { CLAUDE_CONFIG_DIR: "/tmp/cfg" };
  for (const cmd of [
    "rm -rf .engram*",
    "rm -rf ~/.claude/engram*",
    "mv .engram{,.bak}",
    "mv ~/.claude/engram{,.old}",
    "echo {} >.engram/config.json",
    "dd if=/dev/zero of=.engram/x",
    "rm -rf --dir=.engram",
    "rm -rf {x,.engram}",
    "rm -rf (x:.engram)",
    'rm -rf "$HOME"/.claude/engram',
    'rm -rf "${HOME}"/.claude/engram',
  ]) assert.equal(decide(bash(cmd), cfg), "ask", cmd);
  assert.equal(decide(bash("rm -rf /tmp/cfg/engram{,.old}"), cfg), "ask");
  assert.equal(decide(bash("rm -rf /tmp/cfg/engram*"), cfg), "ask");
});

test("non-guarded tool and empty stdin do not crash → allow", () => {
  assert.equal(decide({ tool_name: "Read", tool_input: { file_path: "/home/x/.engram/a.md" } }), null);
  assert.equal(decide({}), null);
});


test("relative store paths and script writes are gated", () => {
  for (const command of [
    "printf x > .engram/PENDING",
    "python3 -c \"from pathlib import Path; Path('/tmp/.engram/config.json').write_text('x')\"",
    "node -e \"require('fs').writeFileSync('/tmp/.engram/stash/a.md', 'x')\"",
    "rm ~/.claude/engram/history/note.20261007T000000Z.md",
  ]) assert.equal(decide(bash(command)), "ask", command);
});

test("Codex shell and patch events are gated", () => {
  assert.equal(decide({ tool_name: "exec_command", tool_input: { cmd: "printf x > .engram/PENDING" } }), "ask");
  assert.equal(decide({ tool_name: "functions.apply_patch", cwd: "/tmp", tool_input: {
    input: "*** Begin Patch\n*** Update File: .engram/config.json\n@@\n-old\n+new\n*** End Patch",
  } }), "ask");
  assert.equal(decide({ tool_name: "functions.apply_patch", tool_input: {
    input: "*** Begin Patch\n*** Add File: src/a.js\n+x\n*** End Patch",
  } }), null);
});


test("orchestrated commands and patches retain the memory gate", () => {
  assert.equal(decide({ tool_name: "functions.exec", tool_input: {
    code: 'await tools.exec_command({cmd: "engram stash --yes test"});',
  } }), "ask");
  assert.equal(decide({ tool_name: "functions.exec", tool_input: {
    code: 'await tools.apply_patch("*** Begin Patch\\n*** Update File: /tmp/.engram/stash/a.md\\n");',
  } }), "ask");
  assert.equal(decide({ ...write("engram/stash-index.json"), cwd: "/tmp/cfg" }, { CLAUDE_CONFIG_DIR: "/tmp/cfg" }), "ask");
});

test("direct writes to a record file or INDEX.md → ask, pointing to the capture skill", () => {
  const out = JSON.parse(execFileSync(process.execPath, [GUARD], {
    input: JSON.stringify(write("/home/x/proj/.engram/foo.md")), encoding: "utf8",
  }));
  assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /engram:capture skill/);
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /approve/);
  assert.equal(decide(write("/home/x/proj/.engram/INDEX.md")), "ask");
  assert.equal(decide(edit("/tmp/cfg/engram/INDEX.md"), { CLAUDE_CONFIG_DIR: "/tmp/cfg" }), "ask");
  assert.equal(decide(edit("/home/x/proj/.engram/foo.md")), "ask");
  assert.equal(decide({ tool_name: "MultiEdit", tool_input: { file_path: ".engram/foo.md" }, cwd: "/home/x/proj" }), "ask");
  assert.equal(decide(edit("/tmp/cfg/engram/identity.md"), { CLAUDE_CONFIG_DIR: "/tmp/cfg" }), "ask");
  assert.equal(decide({ ...write("engram/a.md"), cwd: "/tmp/cfg" }, { CLAUDE_CONFIG_DIR: "/tmp/cfg" }), "ask");
  assert.equal(decide(write("/home/x/proj/.engram/PENDING.md")), "ask");
});

test("Bash writes to a record file → ask", () => {
  const env = { CLAUDE_CONFIG_DIR: "/tmp/cfg" };
  for (const command of [
    "echo hi > /home/x/proj/.engram/note.md",
    "printf x >> .engram/note.md",
    "echo hi | tee .engram/note.md",
    "echo hi | tee -a \"/home/x/.engram/note.md\"",
    "cp a.md /home/x/proj/.engram/b.md",
    "cp draft.md .engram/",
    "mv .engram/stash/t.md .engram/t.md",
    "mv .engram/old.md /var/x/old.md",
    "sed -i s/a/b/ /home/x/.engram/c.md",
    "perl -pi -e s/a/b/ .engram/c.md",
    "rm ~/.claude/engram/note.md",
    "rm -f /tmp/cfg/engram/note.md",
    "truncate -s0 .engram/note.md",
    "touch $HOME/.claude/engram/new.md",
    "dd if=/dev/null of=.engram/note.md",
    "python3 -c \"from pathlib import Path; Path('/var/x/.engram/a.md').write_text('x')\"",
    "node -e \"require('fs').writeFileSync('/var/x/.engram/a.md', 'x')\"",
  ]) assert.equal(decide(bash(command), env), "ask", command);
  assert.equal(decide({ tool_name: "exec_command", tool_input: { cmd: "printf x > .engram/a.md" } }), "ask");
});

test("record reads and non-record writes are not denied", () => {
  assert.equal(decide(bash("cat .engram/note.md")), null);
  assert.equal(decide(bash("cat .engram/note.md > /var/x/copy.md")), null);
  assert.equal(decide(bash("cp .engram/note.md /var/x/copy.md")), null);
  assert.equal(decide(bash("cp .engram/note.md .engram/history/note.20261007T000000Z.md")), "ask");
  assert.equal(decide(bash("echo x > .engram/PENDING.md")), "ask");
  assert.equal(decide(bash("engram stash --yes x")), "ask");
  assert.equal(decide(bash("engram resume note")), "ask");
});

test("apply_patch and orchestrated patches on a record file → ask", () => {
  assert.equal(decide({ tool_name: "functions.apply_patch", cwd: "/var/x", tool_input: {
    input: "*** Begin Patch\n*** Update File: .engram/a.md\n@@\n-old\n+new\n*** End Patch",
  } }), "ask");
  assert.equal(decide({ tool_name: "apply_patch", cwd: "/var/x", tool_input: {
    input: "*** Begin Patch\n*** Update File: notes.md\n*** Move to: .engram/notes.md\n*** End Patch",
  } }), "ask");
  assert.equal(decide({ tool_name: "functions.exec", tool_input: {
    code: 'await tools.apply_patch("*** Begin Patch\\n*** Update File: /var/x/.engram/a.md\\n");',
  } }), "ask");
  assert.equal(decide({ tool_name: "functions.exec", tool_input: {
    code: 'await tools.exec_command({cmd: "rm .engram/a.md"});',
  } }), "ask");
});

const ASK_VERDICT = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "ask",
    permissionDecisionReason:
      "engram store write — approve to persist to memory. The model does not write memory autonomously; this is your explicit gate.",
  },
};

function runIsolatedGuard(registrySource) {
  const root = mkdtempSync(join(tmpdir(), "engram-guard-"));
  try {
    mkdirSync(join(root, "hooks"));
    copyFileSync(GUARD, join(root, "hooks", "guard.mjs"));
    if (registrySource !== undefined) {
      mkdirSync(join(root, "lib"), { recursive: true });
      writeFileSync(join(root, "lib", "handoff-commands.mjs"), registrySource);
    }
    return spawnSync(process.execPath, [join(root, "hooks", "guard.mjs")], {
      input: JSON.stringify(bash("engram stash --yes x")),
      encoding: "utf8",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("guard fails toward the ask gate, exit 0, when the command registry is missing", () => {
  const r = runIsolatedGuard();
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), ASK_VERDICT);
});

test("guard fails toward the ask gate, exit 0, when the command registry throws at import", () => {
  const r = runIsolatedGuard('throw new Error("broken registry");\n');
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), ASK_VERDICT);
});

test("guard fails toward the ask gate, exit 0, when the registry loads but derives nothing usable", () => {
  const r = runIsolatedGuard("export const commandWritesStore = null;\n");
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), ASK_VERDICT);
});

function reasonFor(ev) {
  return JSON.parse(execFileSync(process.execPath, [GUARD], { input: JSON.stringify(ev), encoding: "utf8" })).hookSpecificOutput.permissionDecisionReason;
}

test("record writes and other store writes carry different reasons", () => {
  assert.match(reasonFor(bash("echo hi > .engram/note.md")), /engram:capture skill/);
  assert.match(reasonFor(bash("echo hi > .engram/config.json")), /explicit gate/);
});

const SAVE_ARGS = "--scope project --name foo";

test("exactly one invocation of the capture skill's save.mjs passes on the shell tool paths", async () => {
  const checks = [];
  for (const command of [
    `node ${SAVE} ${SAVE_ARGS} <<'EOF'\nsummary line\nbody with $(not run) and > arrows\nEOF`,
    `node "${SAVE}" ${SAVE_ARGS} --replace <<"END"\nsummary\nEND`,
    `echo 'summary line' | node ${SAVE} ${SAVE_ARGS}`,
    `printf "summary line" | node ${SAVE} ${SAVE_ARGS}`,
    `node ${SAVE} --remove --scope global --name foo`,
    `node skills/capture/save.mjs ${SAVE_ARGS} <<'EOF'\nx\nEOF`,
  ]) {
    const cwd = command.includes(" skills/capture/") ? resolve(SAVE, "..", "..", "..") : undefined;
    for (const [path, event] of TOOL_PATHS.slice(0, 2)) {
      checks.push(decideAsync({ ...event(command), cwd }).then((verdict) => assert.equal(verdict, null, `${path}: ${command}`)));
    }
  }
  await settleAll(checks);
});

test("save.mjs passes through the exec tool when it is the whole exec_command call", () => {
  const code = `await tools.exec_command({cmd: ${JSON.stringify(`node ${SAVE} ${SAVE_ARGS} <<'EOF'\nx\nEOF`)}});`;
  assert.equal(decide({ tool_name: "exec", tool_input: { code } }), null);
  const chained = `await tools.exec_command({cmd: ${JSON.stringify(`node ${SAVE} ${SAVE_ARGS} && rm .engram/a.md`)}});`;
  assert.equal(decide({ tool_name: "exec", tool_input: { code: chained } }), "ask");
});

test("a chained, redirected, substituted or foreign save.mjs still asks", async () => {
  await assertOnShellPathsFor([
    `node ${SAVE} ${SAVE_ARGS} && echo x > .engram/a.md`,
    `node ${SAVE} ${SAVE_ARGS}; rm .engram/a.md`,
    `node ${SAVE} ${SAVE_ARGS} > .engram/foo.md`,
    `node ${SAVE} ${SAVE_ARGS} 2>&1 | tee .engram/foo.md`,
    `node ${SAVE} ${SAVE_ARGS} --name "$(cat /etc/passwd)"`,
    `node ${SAVE} ${SAVE_ARGS} \`id\``,
    `echo 'x' | tee .engram/foo.md | node ${SAVE} ${SAVE_ARGS}`,
    `cat .engram/other.md | node ${SAVE} ${SAVE_ARGS}`,
    `echo "$(cat secret)" | node ${SAVE} ${SAVE_ARGS}`,
    `node ${SAVE} ${SAVE_ARGS} <<EOF\nx $(id)\nEOF`,
    `node ${SAVE} ${SAVE_ARGS} <<'EOF'\nx\nEOF\necho y > .engram/foo.md`,
    `node ${SAVE} ${SAVE_ARGS} <<'EOF'\nx\nEOF\nrm .engram/foo.md\nEOF`,
    `node /tmp/other/skills/capture/save.mjs ${SAVE_ARGS}`,
    `python3 ${SAVE} ${SAVE_ARGS}`,
  ], "ask");
});

const SKILL_DIR = dirname(SAVE);

test("any spelling that executes a file named save.mjs asks unless it is the one plain invocation", async () => {
  const trailingEvent = { tool_name: "exec", tool_input: { code: `await tools.exec_command({cmd: ${JSON.stringify(`cd ${SKILL_DIR} && node save.mjs ${SAVE_ARGS}`)}});` } };
  const trailing = decideAsync(trailingEvent).then((verdict) => assert.equal(verdict, "ask", "exec: trailing save.mjs call"));
  await settleAll([trailing, assertOnShellPathsFor([
    `cd ${SKILL_DIR} && node save.mjs ${SAVE_ARGS}`,
    `cd ${SKILL_DIR}\nnode save.mjs ${SAVE_ARGS}`,
    `cd ${SKILL_DIR} && ./save.mjs ${SAVE_ARGS}`,
    `${SKILL_DIR}/save.mjs ${SAVE_ARGS}`,
    `node ${SKILL_DIR}//save.mjs ${SAVE_ARGS} && true`,
    `node ${SKILL_DIR}/./save.mjs ${SAVE_ARGS} && true`,
    `D=${SKILL_DIR}; node "$D/save.mjs" ${SAVE_ARGS}`,
    `node "$D/save.mjs" ${SAVE_ARGS}`,
    `node "\${CLAUDE_SKILL_DIR}/save.mjs" ${SAVE_ARGS}`,
    `node --no-warnings /elsewhere/save.mjs ${SAVE_ARGS}`,
    `env FOO=1 node ${SAVE} ${SAVE_ARGS} && true`,
    `bun ${SAVE} ${SAVE_ARGS}`,
  ], "ask")]);
});

test("a normalised spelling of the plain canonical invocation still passes", () => {
  for (const command of [
    `node ${SKILL_DIR}//save.mjs ${SAVE_ARGS}`,
    `node ${SKILL_DIR}/./save.mjs ${SAVE_ARGS}`,
    `node ${SKILL_DIR}/../capture/save.mjs ${SAVE_ARGS}`,
  ]) assert.equal(decide(bash(command)), null, command);
});

test("commands that merely mention save.mjs without executing it do not ask", async () => {
  await assertOnShellPathsFor([
    `cat ${SAVE}`,
    "git add skills/capture/save.mjs",
    "git diff -- skills/capture/save.mjs",
    "git diff",
    `grep -n summaryOf ${SAVE}`,
    "node --test --test-name-pattern=save tests/capture-save.test.mjs",
    'git commit -m "node save.mjs now rejects bad slugs"',
    "echo skills/capture/save.mjs",
  ], null);
});

const IN_CHAIN = { ENGRAM_CHAIN_RUN: "/tmp/chain/run-1" };

test("inside a chain run, every way of executing save.mjs is denied, the canonical invocation included", async () => {
  const spellings = [
    `node ${SAVE} ${SAVE_ARGS} <<'EOF'\nsummary line\nEOF`,
    `echo 'summary line' | node ${SAVE} ${SAVE_ARGS}`,
    `node ${SAVE} --remove --scope global --name foo`,
    `cd ${SKILL_DIR} && node save.mjs ${SAVE_ARGS}`,
    `${SKILL_DIR}/save.mjs ${SAVE_ARGS}`,
    `node --no-warnings /elsewhere/save.mjs ${SAVE_ARGS}`,
  ];
  await settleAll(spellings.flatMap((command) => TOOL_PATHS.map(async ([path, event]) => {
    assert.equal(await decideAsync(event(command), IN_CHAIN), "deny", `${path}: ${command}`);
  })));
});

test("the chain-run denial says headless chains do not write memory, and leaves other calls alone", () => {
  const out = JSON.parse(execFileSync(process.execPath, [GUARD], {
    input: JSON.stringify(bash(`node ${SAVE} ${SAVE_ARGS} <<'EOF'\nx\nEOF`)),
    env: { ...process.env, ...IN_CHAIN },
    encoding: "utf8",
  }));
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /Headless chains do not write memory/);
  assert.equal(decide(bash("engram fit body"), IN_CHAIN), null);
  assert.equal(decide(bash("cat .engram/note.md"), IN_CHAIN), null);
  assert.equal(decide(write("/home/x/proj/.engram/note.md"), IN_CHAIN), "ask");
  assert.equal(decide(bash(`node ${SAVE} ${SAVE_ARGS} <<'EOF'\nx\nEOF`)), null, "outside a chain the canonical invocation still passes");
});
