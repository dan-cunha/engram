// engram CLI integration tests — flag parsing, help, stdin. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, existsSync, readFileSync, rmSync, openSync, closeSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { BIN, env, eng, engFail, engAny, savedDir } from "./cli-helpers.mjs";

test("unknown flag is named, with the command's real flags and usage", () => {
  const e = env();
  const out = engFail(e, ["stash", "--yes", "--name", "x", "--body", "B", "--verbose"]);
  assert.ok(out, "stash exits nonzero on an unknown flag");
  assert.match(out, /unknown flags --body, --verbose/, "both bad flags named");
  assert.match(out, /--yes --title --name/, "the real flags listed");
  assert.match(out, /engram stash --yes <body>/, "usage quoted");
  assert.doesNotMatch(out, /no torch body/, "not misreported as an empty body");
  assert.ok(!existsSync(join(savedDir(e), "x.md")), "nothing written");
  rmSync(e.base, { recursive: true, force: true });
});

test("unknown flag on a one-flag command lists its only flag", () => {
  const e = env();
  const out = engFail(e, ["autotorch-root", "--verbose"]);
  assert.match(out, /unknown flag --verbose/);
  assert.match(out, /takes: --json/);
  rmSync(e.base, { recursive: true, force: true });
});

test("every flag each command reads is on its own allowlist", () => {
  const e = env();
  // Representative real invocations; any allowlist omission fails here rather
  // than in the field.
  eng(e, ["stash", "--yes", "--name", "t", "--title", "ti", "--max", "3500", "--run", "p/1", "--kind", "chain-blocked", "body"]);
  eng(e, ["stash", "ls", "--all", "--json"]);
  eng(e, ["stash", "rename", "t", "--title", "retitled", "--json"]);
  eng(e, ["stash", "import-legacy", "--json"]);
  eng(e, ["stash", "prune"]);
  eng(e, ["fit", "--max", "10", "--json", "short"]);
  eng(e, ["config", "prepare", "--json"]);
  eng(e, ["state", "--json"]);
  eng(e, ["resume", "--json", "--stash-dir", savedDir(e), "t"]);
  // No transcript in a temp store, so it exits 1 — only its flags are under test.
  assert.doesNotMatch(engAny(e, ["torch", "--draft", "--session", "x", "--max", "3500"]), /unknown flag/);
  rmSync(e.base, { recursive: true, force: true });
});

test("--help and -h print one command's usage without reading a body", () => {
  const e = env();
  const long = eng(e, ["stash", "--help"]);
  assert.match(long, /engram stash --yes <body>/);
  assert.match(long, /engram stash rename/, "multi-line block kept whole");
  assert.doesNotMatch(long, /engram resume \[slug\]/, "one block, not the whole help");
  assert.equal(eng(e, ["stash", "-h"]), long, "-h matches --help");
  // -h reaches pos, not flags — it must not be taken for a torch body.
  assert.ok(!existsSync(savedDir(e)), "-h did not stash anything");
  rmSync(e.base, { recursive: true, force: true });
});

test("help lists every dispatchable command exactly once", () => {
  const e = env();
  const help = eng(e, ["help"]);
  for (const c of ["dashboard", "api", "resume", "fit", "torch", "stash", "state", "config", "chain"]) {
    assert.match(help, new RegExp(`engram ${c}[ \\n]`), `${c} documented`);
  }
  for (const gone of ["init", "add", "check", "recall", "ls", "why", "budget", "sources", "doctor", "review", "prune", "edit"]) {
    assert.doesNotMatch(help, new RegExp(`^  engram ${gone}[ \\n]`, "m"), `${gone} is gone`);
  }
  rmSync(e.base, { recursive: true, force: true });
});

test("a removed memory command is an unknown command", () => {
  const e = env();
  const out = engFail(e, ["add", "x"]);
  assert.match(out, /unknown command: add/);
  assert.ok(!existsSync(join(e.proj, ".engram")), "nothing written");
  rmSync(e.base, { recursive: true, force: true });
});

test("an unreadable stdin is not reported as an empty body", () => {
  const e = env();
  // Nothing attached to fd 0 — an empty body is the honest answer.
  assert.match(engFail(e, ["stash", "--yes", "--name", "c1"]), /no torch body/, "absent stdin reports an empty body");
  // Attached but unreadable. A directory as fd 0 makes deterministic what the
  // transient pipe EAGAIN did by luck: the read fails. Swallowing it into ""
  // reported "no torch body", which reads as a bad flag and hides the real cause.
  const dir = join(e.base, "as-stdin");
  mkdirSync(dir, { recursive: true });
  const fd = openSync(dir, "r");
  let out;
  try {
    out = spawnSync(BIN, ["stash", "--yes", "--name", "c2"], {
      cwd: e.proj, stdio: [fd, "pipe", "pipe"], encoding: "utf8",
      env: { ...process.env, CLAUDE_CONFIG_DIR: e.cfg },
    });
  } finally { closeSync(fd); }
  const text = `${out.stdout}${out.stderr}`;
  assert.equal(out.status, 1, "exits nonzero");
  assert.match(text, /stdin was attached but could not be read/, "the read failure is named");
  assert.match(text, /not an empty body/, "explicitly distinguished from an empty body");
  assert.doesNotMatch(text, /no torch body/, "not the empty-body message");
  assert.ok(!existsSync(join(savedDir(e), "c2.md")), "nothing written");
  // A pipe carrying a body still works.
  eng(e, ["stash", "--yes", "--name", "c3"], "piped torch\n");
  assert.match(readFileSync(join(savedDir(e), "c3.md"), "utf8"), /piped torch/);
  rmSync(e.base, { recursive: true, force: true });
});

test("usage text names stash --max and --run", () => {
  const e = env();
  const stash = eng(e, ["stash", "--help"]);
  assert.match(stash, /--max/);
  assert.match(stash, /--run <key> --kind <kind>/);
  rmSync(e.base, { recursive: true, force: true });
});
