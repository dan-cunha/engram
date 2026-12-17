// torch CLI integration tests — stash and fit. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { env, tc, savedDir, BIN } from "./cli-helpers.mjs";
import { splitStashes, parseStash } from "../lib/stash.mjs";
import { projectKey } from "../lib/project-key.mjs";

test("stash → ls → resume injects and atomically pops", () => {
  const e = env();
  tc(e, ["stash", "--yes", "--name", "wip", "--title", "finish the cutover", "torch body: do the thing"]);
  const f = join(savedDir(e), "wip.md");
  assert.ok(existsSync(f), "stash file written under the saved folder");
  assert.match(tc(e, ["stash", "ls"]), /wip.*finish the cutover/);
  const out = tc(e, ["resume", "wip"]);
  assert.match(out, /torch body: do the thing/, "body injected");
  assert.match(out, /popped/, "pop announced");
  assert.ok(!existsSync(f), "stash file deleted after resume (atomic pop)");
  assert.match(tc(e, ["resume"]), /no stashed torches/, "gone from the list");
  rmSync(e.base, { recursive: true, force: true });
});

test("stash refuses to write without --yes (torch = inline text, not a disk write)", () => {
  const e = env();
  let threw = false, stderr = "";
  try { tc(e, ["stash", "--name", "wip", "torch body"]); }
  catch (err) { threw = true; stderr = String(err.stderr || "") + String(err.message || ""); }
  assert.ok(threw, "bare stash must exit non-zero");
  assert.match(stderr, /refusing to stash|word "stash"/, "guard message explains the rule");
  assert.ok(!existsSync(join(savedDir(e), "wip.md")), "no stash file written");
  rmSync(e.base, { recursive: true, force: true });
});

test("stash auto-titles from the goal line; rename retitles", () => {
  const e = env();
  tc(e, ["stash", "--yes", "--name", "wip", "# ship the thing\n\n## Next do it"]);
  assert.match(tc(e, ["stash", "ls"]), /wip.*ship the thing/, "title auto-derived from goal line");
  tc(e, ["stash", "rename", "wip", "shorter title"]);
  assert.match(tc(e, ["stash", "ls"]), /wip.*shorter title/, "rename applied");
  assert.match(readFileSync(join(savedDir(e), "wip.md"), "utf8"), /title: shorter title/);
  rmSync(e.base, { recursive: true, force: true });
});

test("fit measures a torch against the cap", () => {
  const e = env();
  assert.match(tc(e, ["fit", "a short torch"]), /13\/1800 chars · 1\/15 lines — ok/);
  assert.match(tc(e, ["fit"], "piped torch body"), /16\/1800 chars · 1\/15 lines — ok/, "body via stdin");

  const over = "x".repeat(1801);
  let threw = false, stderr = "";
  try { tc(e, ["fit"], over); }
  catch (err) { threw = true; stderr = String(err.stderr || ""); }
  assert.ok(threw, "over cap must exit non-zero");
  assert.match(stderr, /1801\/1800 chars — OVER by 1; recompress, never truncate/);
  rmSync(e.base, { recursive: true, force: true });
});

const lineBody = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n\n");

test("fit counts non-blank lines: 12 passes, 20 exits 1 naming lines, --max-lines overrides, --json carries the line fields", () => {
  const e = env();
  assert.match(tc(e, ["fit"], lineBody(12)), /^fit: \d+\/1800 chars · 12\/15 lines — ok$/m);
  let err;
  try { tc(e, ["fit"], lineBody(20)); } catch (x) { err = x; }
  assert.equal(err?.status, 1);
  assert.match(String(err.stderr), /^fit: 20\/15 lines — OVER by 5; recompress, never truncate$/m);
  assert.doesNotMatch(String(err.stderr), /chars — OVER/);
  assert.match(tc(e, ["fit", "--max-lines", "20"], lineBody(20)), /20\/20 lines — ok/);
  assert.throws(() => tc(e, ["fit", "--max-lines", "0"], "x"), /./);
  try { tc(e, ["fit", "--json"], lineBody(20)); } catch (x) { err = x; }
  assert.deepEqual(JSON.parse(String(err.stdout)), { ok: true, n: 168, cap: 1800, lines: 20, lineCap: 15, charsOver: 0, linesOver: 5, over: 5 });
  const both = (() => { try { tc(e, ["fit", "--max", "5"], lineBody(20)); } catch (x) { return String(x.stderr); } })();
  assert.match(both, /chars — OVER by \d+; 20\/15 lines — OVER by 5; recompress, never truncate/);
  mkdirSync(join(e.proj, ".engram"), { recursive: true });
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ prepare: { max_torch_lines: 3 } }));
  assert.match(tc(e, ["fit"], lineBody(3)), /3\/3 lines — ok/);
  assert.throws(() => tc(e, ["fit"], lineBody(4)), /./);
  rmSync(e.base, { recursive: true, force: true });
});

test("stash refuses a body over the line cap and writes nothing", () => {
  const e = env();
  let err;
  try { tc(e, ["stash", "--yes", "--name", "tall"], lineBody(20)); } catch (x) { err = x; }
  assert.equal(err?.status, 1);
  assert.match(String(err.stderr), /torch stash: 20\/15 lines — OVER by 5/);
  assert.ok(!existsSync(join(savedDir(e), "tall.md")), "no stash file written");
  tc(e, ["stash", "--yes", "--name", "ok"], lineBody(15));
  assert.ok(existsSync(join(savedDir(e), "ok.md")));
  rmSync(e.base, { recursive: true, force: true });
});

test("fit --max overrides the cap; project config can lower it", () => {
  const e = env();
  assert.throws(() => tc(e, ["fit", "--max", "5", "abcdefgh"]), /./);
  assert.match(tc(e, ["fit", "--max", "50", "abcdefgh"]), /8\/50 chars · 1\/15 lines — ok/);
  mkdirSync(join(e.proj, ".engram"), { recursive: true });
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ prepare: { max_torch_chars: 10 } }));
  assert.match(tc(e, ["fit", "under"]), /5\/10 chars · 1\/15 lines — ok/);
  assert.throws(() => tc(e, ["fit", "well over ten chars"]), /./);
  rmSync(e.base, { recursive: true, force: true });
});

test("stash refuses an over-cap torch and writes nothing", () => {
  const e = env();
  let threw = false, stderr = "";
  try { tc(e, ["stash", "--yes", "--name", "big"], "y".repeat(1900)); }
  catch (err) { threw = true; stderr = String(err.stderr || ""); }
  assert.ok(threw, "over-cap stash must exit non-zero");
  assert.match(stderr, /torch stash: 1900\/1800 chars — OVER by 100/);
  assert.ok(!existsSync(join(savedDir(e), "big.md")), "no stash file written");
  rmSync(e.base, { recursive: true, force: true });
});

test("stash records its project and ls --all --json carries it", () => {
  const e = env();
  tc(e, ["stash", "--yes", "--name", "wip", "--title", "finish the cutover", "body"]);
  assert.match(readFileSync(join(savedDir(e), "wip.md"), "utf8"), new RegExp(`^project: ${e.proj}$`, "m"));
  const rows = JSON.parse(tc(e, ["stash", "ls", "--all", "--json"]));
  assert.deepEqual(rows.map((r) => [r.name, r.project, r.store]), [["wip", e.proj, savedDir(e)]]);
  rmSync(e.base, { recursive: true, force: true });
});

test("two projects sharing a folder name keep their own torches in the local list", () => {
  const e = env();
  tc(e, ["stash", "--yes", "--name", "mine", "body"]);
  const elsewhere = join(e.base, "elsewhere", "proj");
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(join(savedDir(e), "theirs.md"), `---\ntitle: theirs\nname: theirs\nproject: ${elsewhere}\n---\nbody\n`);
  assert.deepEqual(JSON.parse(tc(e, ["stash", "ls", "--json"])).map((s) => s.name), ["mine"]);
  assert.deepEqual(JSON.parse(tc(e, ["stash", "ls", "--all", "--json"])).map((s) => s.name).sort(), ["mine", "theirs"]);
  rmSync(e.base, { recursive: true, force: true });
});

function otherProjectNamedProj(e) {
  const other = join(e.base, "elsewhere", "proj");
  mkdirSync(join(other, ".git"), { recursive: true });
  return other;
}

test("a same-named project saves the same torch name into its own folder and leaves the first project's torch alone", () => {
  const e = env();
  const other = otherProjectNamedProj(e);
  tc(e, ["stash", "--yes", "--name", "wip", "--title", "mine", "my body"]);
  const out = JSON.parse(execFileSync(BIN, ["stash", "--yes", "--name", "wip", "--title", "theirs", "their body", "--json"], {
    cwd: other, encoding: "utf8", env: { ...process.env, HOME: e.base, CLAUDE_CONFIG_DIR: e.cfg },
  }));
  assert.equal(out.name, "wip");
  assert.equal(out.path, join(e.cfg, "torch", "saved", projectKey(other), "wip.md"));
  assert.notEqual(out.path, join(savedDir(e), "wip.md"));
  assert.match(readFileSync(join(savedDir(e), "wip.md"), "utf8"), /my body/, "first project's torch untouched");
  assert.match(readFileSync(out.path, "utf8"), new RegExp(`project: ${other}\\n`));
  assert.deepEqual(JSON.parse(tc(e, ["stash", "ls", "--json"])).map((s) => s.name), ["wip"]);
  assert.match(tc(e, ["stash", "--yes", "--name", "wip", "--title", "mine again", "my body 2"]), /stashed: .*wip\.md  \[mine again\]  — .* resume wip /);
  assert.match(readFileSync(join(savedDir(e), "wip.md"), "utf8"), /my body 2/, "same project still overwrites its own");
  rmSync(e.base, { recursive: true, force: true });
});

test("the local list compares realpaths, and keeps files whose recorded project no longer exists", () => {
  const e = env();
  const link = join(e.base, "link-to-proj");
  symlinkSync(e.proj, link);
  mkdirSync(savedDir(e), { recursive: true });
  writeFileSync(join(savedDir(e), "via-link.md"), `---\ntitle: via link\nname: via-link\nproject: ${link}\n---\nbody\n`);
  writeFileSync(join(savedDir(e), "moved.md"), `---\ntitle: moved\nname: moved\nproject: ${join(e.base, "gone", "proj")}\n---\nbody\n`);
  const other = otherProjectNamedProj(e);
  writeFileSync(join(savedDir(e), "theirs.md"), `---\ntitle: theirs\nname: theirs\nproject: ${other}\n---\nbody\n`);
  assert.deepEqual(JSON.parse(tc(e, ["stash", "ls", "--json"])).map((s) => s.name).sort(), ["moved", "via-link"]);
  rmSync(e.base, { recursive: true, force: true });
});

test("stash ls --all skips a directory named like a torch, a dangling symlink and an unreadable file", () => {
  const e = env();
  tc(e, ["stash", "--yes", "--name", "good", "body"]);
  mkdirSync(join(savedDir(e), "broken.md"));
  symlinkSync(join(e.base, "nowhere"), join(savedDir(e), "dangling.md"));
  symlinkSync(join(e.base, "nowhere"), join(e.cfg, "torch", "saved", "dangling-folder"));
  writeFileSync(join(e.cfg, "torch", "saved", "plain-file"), "x");
  assert.deepEqual(JSON.parse(tc(e, ["stash", "ls", "--all", "--json"])).map((s) => s.name), ["good"]);
  rmSync(e.base, { recursive: true, force: true });
});

test("stash migrate is gone", () => {
  const e = env();
  assert.doesNotMatch(tc(e, ["stash", "--help"]), /stash migrate/);
  rmSync(e.base, { recursive: true, force: true });
});

const DONE_TORCH = "# ship it\n\n## Next   none — chain done at generation 2, Done-when check passed; record only, nothing to resume\n## Where  x";

test("finished chain stashes stay out of the open-threads line and prune clears only them", () => {
  const e = env();
  const dir = savedDir(e);
  tc(e, ["stash", "--yes", "--name", "open-one", "--title", "still open", "# goal\n\n## Next do it"]);
  tc(e, ["stash", "--yes", "--name", "chain-blocked-x", "--title", "chain blocked: x", "# goal\n\n## Next blocked"]);
  tc(e, ["stash", "--yes", "--name", "chain-done-legacy", "--title", "chain done: legacy", DONE_TORCH]);
  writeFileSync(join(dir, "chain-done-marked.md"), "---\ntitle: renamed\nname: chain-done-marked\nscope: project\nlast_verified: 2026-01-01\nttl: 30d\nkind: chain-done\n---\n# goal\n\n## Next whatever\n");
  const previousConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = e.cfg;
  let stashes, finished;
  try { ({ stashes, finished } = splitStashes(e.proj)); }
  finally {
    if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previousConfigDir;
  }
  assert.deepEqual(stashes.map((x) => x.name).sort(), ["chain-blocked-x", "open-one"]);
  assert.deepEqual(finished.map((x) => x.name).sort(), ["chain-done-legacy", "chain-done-marked"]);
  assert.match(tc(e, ["stash", "prune"]), /DRY-RUN: would remove 2/);
  assert.ok(existsSync(join(dir, "chain-done-legacy.md")), "dry run deletes nothing");
  assert.match(tc(e, ["stash", "prune", "--apply"]), /removed 2/);
  assert.ok(!existsSync(join(dir, "chain-done-legacy.md")) && !existsSync(join(dir, "chain-done-marked.md")));
  assert.ok(existsSync(join(dir, "open-one.md")) && existsSync(join(dir, "chain-blocked-x.md")));
  rmSync(e.base, { recursive: true, force: true });
});

test("TORCH_PROG names the program in output and TORCH_CWD is the directory torch acts on", () => {
  const e = env();
  const out = tc(e, ["stash", "--yes", "--name", "wip", "body"], "", { TORCH_PROG: "engram", TORCH_CWD: e.proj });
  assert.match(out, /— engram resume wip {2}\(rename: engram stash rename wip /);
  assert.match(tc(e, ["resume"], "", { TORCH_PROG: "engram" }), /^stashed torches:[\s\S]*\nengram resume <slug> to inject \+ pop one\n$/);
  assert.match(tc(e, ["stash", "--help"], "", { TORCH_PROG: "engram" }), /^ {2}engram stash --yes/);
  rmSync(e.base, { recursive: true, force: true });
});

test("a torch titled like a literal (true, false, null, 123) stashes and resumes as text", () => {
  const e = env();
  for (const title of ["true", "false", "null", "123"]) {
    const name = `lit-${title}`;
    tc(e, ["stash", "--yes", "--name", name, "--title", title, "# goal\n\n## Next do it"]);
    assert.strictEqual(parseStash(join(savedDir(e), `${name}.md`)).title, title, "title survives frontmatter parsing as a string");
    assert.match(tc(e, ["resume", name]), /## Next do it/);
  }
  assert.match(tc(e, ["resume"]), /no stashed torches/);
  rmSync(e.base, { recursive: true, force: true });
});

test("resume and rename: exact slug wins, a unique substring resolves, an ambiguous substring changes nothing and lists the matches", () => {
  const e = env();
  for (const name of ["ship", "ship-docs", "ship-api", "audit"]) tc(e, ["stash", "--yes", "--name", name, "--title", name, `body of ${name}`]);
  const run = (args) => spawnSync(BIN, args, { cwd: e.proj, encoding: "utf8", env: { ...process.env, HOME: e.base, CLAUDE_CONFIG_DIR: e.cfg } });
  const refusal = (r) => {
    const [, listed] = /^"sh" matches 3 stashed torches: (.+) — name one exactly\n$/.exec(r.stderr) ?? [];
    return listed?.split(", ").sort();
  };
  const resume = run(["resume", "sh"]);
  assert.equal(resume.status, 1);
  assert.deepEqual(refusal(resume), ["ship", "ship-api", "ship-docs"], "one clean message line, no stack trace");
  const rename = run(["stash", "rename", "sh", "new title"]);
  assert.equal(rename.status, 1);
  assert.deepEqual(refusal(rename), ["ship", "ship-api", "ship-docs"]);
  assert.match(tc(e, ["stash", "ls"]), /ship-api {2}\([^)]*\) {2}— ship-api\n/, "nothing retitled");
  assert.ok(existsSync(join(savedDir(e), "ship-api.md")) && existsSync(join(savedDir(e), "ship-docs.md")), "nothing popped");
  assert.match(tc(e, ["resume", "ship"]), /body of ship\n/, "exact slug wins over longer matches");
  assert.ok(existsSync(join(savedDir(e), "ship-docs.md")), "other ship-* stashes untouched");
  assert.match(tc(e, ["resume", "aud"]), /body of audit/, "unique substring resolves");
  tc(e, ["stash", "rename", "docs", "docs retitled"]);
  assert.match(tc(e, ["stash", "ls"]), /ship-docs.*docs retitled/, "unique substring renames");
  rmSync(e.base, { recursive: true, force: true });
});
