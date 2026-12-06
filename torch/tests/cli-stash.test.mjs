// torch CLI integration tests — stash and fit. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { env, tc, savedDir, retiredDir as retiredDirOf, BIN } from "./cli-helpers.mjs";
import { splitStashes, parseStash } from "../lib/stash.mjs";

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
  assert.match(tc(e, ["fit", "a short torch"]), /13\/3500 chars — ok/);
  assert.match(tc(e, ["fit"], "piped torch body"), /16\/3500 chars — ok/, "body via stdin");

  const over = "x".repeat(3501);
  let threw = false, stderr = "";
  try { tc(e, ["fit"], over); }
  catch (err) { threw = true; stderr = String(err.stderr || ""); }
  assert.ok(threw, "over cap must exit non-zero");
  assert.match(stderr, /3501\/3500 chars — OVER by 1; recompress, never truncate/);
  rmSync(e.base, { recursive: true, force: true });
});

test("fit --max overrides the cap; project config can lower it", () => {
  const e = env();
  assert.throws(() => tc(e, ["fit", "--max", "5", "abcdefgh"]), /./);
  assert.match(tc(e, ["fit", "--max", "50", "abcdefgh"]), /8\/50 chars — ok/);
  mkdirSync(join(e.proj, ".engram"), { recursive: true });
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ prepare: { max_torch_chars: 10 } }));
  assert.match(tc(e, ["fit", "under"]), /5\/10 chars — ok/);
  assert.throws(() => tc(e, ["fit", "well over ten chars"]), /./);
  rmSync(e.base, { recursive: true, force: true });
});

test("stash refuses an over-cap torch and writes nothing", () => {
  const e = env();
  let threw = false, stderr = "";
  try { tc(e, ["stash", "--yes", "--name", "big"], "y".repeat(3600)); }
  catch (err) { threw = true; stderr = String(err.stderr || ""); }
  assert.ok(threw, "over-cap stash must exit non-zero");
  assert.match(stderr, /torch stash: 3600\/3500 chars — OVER by 100/);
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

test("saving a name another project of the same folder name already holds writes a hashed name instead of overwriting", () => {
  const e = env();
  const other = otherProjectNamedProj(e);
  tc(e, ["stash", "--yes", "--name", "wip", "--title", "mine", "my body"]);
  const out = JSON.parse(execFileSync(BIN, ["stash", "--yes", "--name", "wip", "--title", "theirs", "their body", "--json"], {
    cwd: other, encoding: "utf8", env: { ...process.env, HOME: e.base, CLAUDE_CONFIG_DIR: e.cfg },
  }));
  assert.match(out.name, /^wip-[0-9a-f]{6}$/);
  assert.equal(out.path, join(savedDir(e), `${out.name}.md`));
  assert.match(readFileSync(join(savedDir(e), "wip.md"), "utf8"), /my body/, "first project's torch untouched");
  assert.match(readFileSync(out.path, "utf8"), new RegExp(`name: ${out.name}\\n[\\s\\S]*project: ${other}\\n`));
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

const LEGACY = "---\ntitle: old thing\nname: old\nscope: project\nlast_verified: 2026-07-01\nttl: 30d\n---\nold body\n";

function plantLegacy(e, root, name, content = LEGACY) {
  const dir = join(root, ".engram", "stash");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.md`), content);
  return join(dir, `${name}.md`);
}

test("stash import-legacy copies this project's legacy stashes forward, leaves originals, and is idempotent", () => {
  const e = env();
  const original = plantLegacy(e, e.proj, "old");
  const first = JSON.parse(tc(e, ["stash", "import-legacy", "--json"]));
  assert.deepEqual(first.copied.map((r) => [r.name, r.project]), [["old", e.proj]]);
  assert.equal(readFileSync(original, "utf8"), LEGACY, "original untouched");
  const copy = readFileSync(join(savedDir(e), "old.md"), "utf8");
  assert.match(copy, new RegExp(`\nproject: ${e.proj}\n`));
  assert.match(tc(e, ["stash", "ls"]), /old.*old thing/);
  const second = JSON.parse(tc(e, ["stash", "import-legacy", "--json"]));
  assert.deepEqual([second.copied.length, second.skipped.map((r) => r.name), second.clashes.length], [0, ["old"], 0]);
  assert.match(tc(e, ["stash", "import-legacy"]), /skipped  old.*\nimported 0, skipped 1, clashes 0/);
  rmSync(e.base, { recursive: true, force: true });
});

test("stash import-legacy reports a name clash with different content and does not overwrite", () => {
  const e = env();
  tc(e, ["stash", "--yes", "--name", "old", "--title", "new work", "fresh body"]);
  const before = readFileSync(join(savedDir(e), "old.md"), "utf8");
  plantLegacy(e, e.proj, "old");
  const r = JSON.parse(tc(e, ["stash", "import-legacy", "--json"]));
  assert.deepEqual([r.copied.length, r.skipped.length, r.clashes.map((c) => c.name)], [0, 0, ["old"]]);
  assert.equal(readFileSync(join(savedDir(e), "old.md"), "utf8"), before);
  assert.match(tc(e, ["stash", "import-legacy"]), /CLASH    old/);
  rmSync(e.base, { recursive: true, force: true });
});

test("stash import-legacy also imports projects named by the legacy stash index", () => {
  const e = env();
  const other = join(e.base, "other");
  const original = plantLegacy(e, other, "far", LEGACY.replace("name: old", "name: far"));
  mkdirSync(join(e.cfg, "engram"), { recursive: true });
  writeFileSync(join(e.cfg, "engram", "stash-index.json"), JSON.stringify({ [original]: { name: "far", store: join(other, ".engram", "stash") } }));
  const r = JSON.parse(tc(e, ["stash", "import-legacy", "--json"]));
  assert.deepEqual(r.copied.map((c) => [c.name, c.project, c.to]), [["far", other, join(e.cfg, "torch", "saved", "other", "far.md")]]);
  assert.deepEqual(JSON.parse(tc(e, ["stash", "ls", "--all", "--json"])).map((x) => [x.name, x.project]), [["far", other]]);
  assert.ok(existsSync(original));
  rmSync(e.base, { recursive: true, force: true });
});

test("import-legacy puts the project line into an empty or CRLF frontmatter block", () => {
  const e = env();
  plantLegacy(e, e.proj, "empty", "---\n---\nempty body\n");
  plantLegacy(e, e.proj, "crlf", "---\r\ntitle: crlf thing\r\nname: crlf\r\n---\r\ncrlf body\r\n");
  JSON.parse(tc(e, ["stash", "import-legacy", "--json"]));
  assert.equal(readFileSync(join(savedDir(e), "empty.md"), "utf8"), `---\nproject: ${e.proj}\n---\nempty body\n`);
  assert.equal(readFileSync(join(savedDir(e), "crlf.md"), "utf8"), `---\r\ntitle: crlf thing\r\nname: crlf\r\nproject: ${e.proj}\r\n---\r\ncrlf body\r\n`);
  rmSync(e.base, { recursive: true, force: true });
});

test("import-legacy copies stash-retired into the retired folder with the same skip and clash rules, reported separately", () => {
  const e = env();
  const retired = join(e.proj, ".engram", "stash-retired");
  mkdirSync(retired, { recursive: true });
  writeFileSync(join(retired, "settled.md"), LEGACY.replace("name: old", "name: settled"));
  writeFileSync(join(retired, "clash.md"), LEGACY.replace("name: old", "name: clash"));
  mkdirSync(join(e.cfg, "torch", "retired", "proj"), { recursive: true });
  writeFileSync(join(e.cfg, "torch", "retired", "proj", "clash.md"), "different");
  const first = JSON.parse(tc(e, ["stash", "import-legacy", "--json"]));
  assert.deepEqual([first.copied.length, first.retired.copied.map((r) => r.name), first.retired.clashes.map((r) => r.name)], [0, ["settled"], ["clash"]]);
  assert.match(readFileSync(join(retiredDirOf(e), "settled.md"), "utf8"), new RegExp(`\nproject: ${e.proj}\n`));
  assert.equal(readFileSync(join(retiredDirOf(e), "clash.md"), "utf8"), "different");
  assert.ok(existsSync(join(retired, "settled.md")), "original untouched");
  const second = JSON.parse(tc(e, ["stash", "import-legacy", "--json"]));
  assert.deepEqual([second.retired.copied.length, second.retired.skipped.map((r) => r.name)], [0, ["settled"]]);
  assert.match(tc(e, ["stash", "import-legacy"]), /retired imported 0, skipped 1, clashes 1$/m);
  assert.ok(!existsSync(savedDir(e)), "retired files do not land in the saved folder");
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
