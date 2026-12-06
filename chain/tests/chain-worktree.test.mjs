// engram chain tests — start --worktree. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { execFileSync } from "node:child_process";
import { world, done, startRun, call, chain, gitRepo } from "./chain-helpers.mjs";
import { newRun } from "../lib/chain-supervisor.mjs";

const finish = (w, runDir) => call(w, 1, { sh: `touch '${join(runDir, "DONE")}'` });
const readState = (runDir) => JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
const childCwd = (w) => readFileSync(join(w.fake, "cwd-1"), "utf8").trim();

test("worktree: without the flag the child runs in the live checkout and run.json has no worktree", () => {
  const w = world();
  gitRepo(w);
  const runDir = startRun(w);
  finish(w, runDir);
  const out = chain(w, ["start", runDir]);
  assert.doesNotMatch(out, /worktree/);
  assert.equal(childCwd(w), realpathSync(w.proj));
  assert.equal(readState(runDir).worktree, undefined);
  assert.equal(existsSync(join(w.proj, ".worktrees")), false);
  assert.equal(existsSync(join(w.proj, ".gitignore")), false);
  done(w);
});

test("worktree: --worktree creates .worktrees/<run> on chain/<run>, records it, and runs the child there", () => {
  const w = world();
  const git = gitRepo(w);
  const runDir = startRun(w);
  finish(w, runDir);
  const out = chain(w, ["start", runDir, "--worktree"]);
  const slug = basename(runDir);
  const tree = join(realpathSync(w.proj), ".worktrees", slug);
  const head = git("rev-parse", "HEAD").trim();
  assert.match(out, new RegExp(`worktree ${tree} on chain/${slug} \\(base main ${head.slice(0, 7)}\\)`));
  assert.equal(childCwd(w), tree);
  assert.deepEqual(readState(runDir).worktree, { path: tree, branch: `chain/${slug}`, base: head, baseRef: "main", subdir: "" });
  assert.equal(readState(runDir).cwd, w.proj);
  assert.match(git("worktree", "list"), new RegExp(`${tree}\\s+${head.slice(0, 7)} \\[chain/${slug}\\]`));
  assert.equal(git("-C", tree, "rev-parse", "--abbrev-ref", "HEAD").trim(), `chain/${slug}`);
  assert.match(chain(w, ["status", runDir]), new RegExp(`worktree    ${tree} · chain/${slug} · base main ${head.slice(0, 7)}`));
  done(w);
});

test("worktree: --worktree on a run that already has a tree is refused", () => {
  const w = world();
  gitRepo(w);
  const runDir = startRun(w);
  finish(w, runDir);
  chain(w, ["start", runDir, "--worktree"]);
  assert.throws(() => chain(w, ["start", runDir, "--worktree"]), /already has a worktree/);
  done(w);
});

test("worktree: adds .worktrees/ to .gitignore when missing, and leaves an existing entry alone", () => {
  const w = world();
  gitRepo(w);
  writeFileSync(join(w.proj, ".gitignore"), "node_modules");
  const runDir = startRun(w);
  finish(w, runDir);
  const out = chain(w, ["start", runDir, "--worktree"]);
  assert.match(out, /added \.worktrees\/ to .*\.gitignore/);
  assert.equal(readFileSync(join(w.proj, ".gitignore"), "utf8"), "node_modules\n.worktrees/\n");

  const second = startRun(w);
  call(w, 2, { sh: `touch '${join(second, "DONE")}'` });
  const again = chain(w, ["start", second, "--worktree"]);
  assert.doesNotMatch(again, /added/);
  assert.equal(readFileSync(join(w.proj, ".gitignore"), "utf8"), "node_modules\n.worktrees/\n");
  done(w);
});

test("worktree: fails before any generation outside a git repo", () => {
  const w = world();
  const runDir = startRun(w);
  finish(w, runDir);
  assert.throws(() => chain(w, ["start", runDir, "--worktree"]), /needs .* to be a git repo/);
  assert.equal(existsSync(join(w.fake, "count")), false);
  assert.equal(existsSync(join(w.proj, ".worktrees")), false);
  assert.equal(readState(runDir).worktree, undefined);
  done(w);
});

test("worktree: fails when the path or the branch already exists, touching nothing", () => {
  const w = world();
  const git = gitRepo(w);
  const runDir = startRun(w);
  finish(w, runDir);
  const slug = basename(runDir);
  mkdirSync(join(w.proj, ".worktrees", slug), { recursive: true });
  assert.throws(() => chain(w, ["start", runDir, "--worktree"]), /already exists/);
  assert.equal(existsSync(join(w.proj, ".gitignore")), false);
  assert.equal(existsSync(join(w.fake, "count")), false);

  const other = startRun(w);
  git("branch", `chain/${basename(other)}`);
  assert.throws(() => chain(w, ["start", other, "--worktree"]), new RegExp(`branch chain/${basename(other)} already exists`));
  assert.equal(existsSync(join(w.proj, ".gitignore")), false);
  done(w);
});

test("worktree: refuses a run that already started in the live checkout", () => {
  const w = world();
  gitRepo(w);
  const runDir = startRun(w);
  writeFileSync(join(runDir, "gen-1.jsonl"), "");
  assert.throws(() => chain(w, ["start", runDir, "--worktree"]), /before generation 1/);
  done(w);
});

test("worktree: a run created in a subdirectory gets the same subdirectory inside the tree", () => {
  const w = world();
  gitRepo(w);
  const sub = join(w.proj, "packages", "api");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, "index.js"), "x\n");
  execFileSync("git", ["-C", w.proj, "add", "."]);
  execFileSync("git", ["-C", w.proj, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "api"]);
  const torchFile = join(w.base, "t.md");
  writeFileSync(torchFile, "# t\n\n## Next   go\n");
  const runDir = newRun({ goal: "Done when: x", torch: torchFile, cwd: sub });
  finish(w, runDir);
  chain(w, ["start", runDir, "--worktree"]);
  const tree = join(realpathSync(w.proj), ".worktrees", basename(runDir));
  assert.equal(childCwd(w), join(tree, "packages", "api"));
  assert.equal(readState(runDir).worktree.path, tree);
  assert.equal(readState(runDir).worktree.subdir, join("packages", "api"));
  done(w);
});

test("worktree: a subdirectory that is not committed is refused and rolled back", () => {
  const w = world();
  const git = gitRepo(w);
  const sub = join(w.proj, "scratch");
  mkdirSync(sub);
  const torchFile = join(w.base, "t.md");
  writeFileSync(torchFile, "# t\n\n## Next   go\n");
  const runDir = newRun({ goal: "Done when: x", torch: torchFile, cwd: sub });
  assert.throws(() => chain(w, ["start", runDir, "--worktree"]), /scratch is not in/);
  assert.equal(git("worktree", "list").trim().split("\n").length, 1);
  assert.equal(git("branch", "--list", `chain/${basename(runDir)}`).trim(), "");
  assert.equal(existsSync(join(w.proj, ".gitignore")), false);
  assert.equal(readState(runDir).worktree, undefined);
  done(w);
});

test("worktree: a recorded tree that is gone refuses start, foreground and detached, cleanly and leaves run.json alone", () => {
  const w = world();
  const git = gitRepo(w);
  const runDir = startRun(w);
  finish(w, runDir);
  chain(w, ["start", runDir, "--worktree"]);
  const { worktree } = readState(runDir);
  git("worktree", "remove", "--force", worktree.path);
  const before = readFileSync(join(runDir, "run.json"), "utf8");
  const err = (args) => { try { chain(w, args); } catch (e) { return String(e.stderr) + String(e.stdout); } return ""; };
  for (const args of [["start", runDir], ["start", runDir, "--detach"]]) {
    const out = err(args);
    assert.ok(out.includes(`worktree ${worktree.path} is missing`), out);
    assert.match(out, /git -C .* worktree add .* chain\/.*delete the "worktree" key/);
  }
  assert.equal(readFileSync(join(runDir, "run.json"), "utf8"), before);
  assert.equal(existsSync(worktree.path), false);
  done(w);
});

test("worktree: preflight runs first, so a refused start creates nothing", () => {
  const w = world();
  const git = gitRepo(w);
  const runDir = startRun(w);
  writeFileSync(join(runDir, "STOP"), "x\n");
  assert.throws(() => chain(w, ["start", runDir, "--worktree"]), /refused: STOP exists/);
  assert.equal(git("worktree", "list").trim().split("\n").length, 1);
  assert.equal(git("branch", "--list", "chain/*").trim(), "");
  assert.equal(existsSync(join(w.proj, ".gitignore")), false);
  assert.equal(existsSync(join(w.proj, ".worktrees")), false);
  assert.equal(readState(runDir).worktree, undefined);
  done(w);
});

test("worktree: an ignore rule from .git/info/exclude counts, so .gitignore is left alone", () => {
  const w = world();
  gitRepo(w);
  writeFileSync(join(w.proj, ".git", "info", "exclude"), "/.worktrees\n");
  const runDir = startRun(w);
  finish(w, runDir);
  const out = chain(w, ["start", runDir, "--worktree"]);
  assert.doesNotMatch(out, /added/);
  assert.equal(existsSync(join(w.proj, ".gitignore")), false);
  done(w);
});

test("worktree: a failed git worktree add leaves no tree, branch, record or .gitignore edit", () => {
  const w = world();
  const git = gitRepo(w);
  writeFileSync(join(w.proj, ".worktrees"), "in the way\n");
  const runDir = startRun(w);
  finish(w, runDir);
  assert.throws(() => chain(w, ["start", runDir, "--worktree"]), /git worktree add failed/);
  assert.equal(git("worktree", "list").trim().split("\n").length, 1);
  assert.equal(git("branch", "--list", "chain/*").trim(), "");
  assert.equal(existsSync(join(w.proj, ".gitignore")), false);
  assert.equal(readState(runDir).worktree, undefined);
  assert.equal(existsSync(join(w.fake, "count")), false);
  done(w);
});

test("worktree: warns that a dirty live checkout's changes are not in the tree, and not when it is clean", () => {
  const w = world();
  gitRepo(w);
  writeFileSync(join(w.proj, "README.md"), "changed\n");
  const runDir = startRun(w);
  finish(w, runDir);
  assert.match(chain(w, ["start", runDir, "--worktree"]), /warning: the live checkout at .* has uncommitted changes; they are not in the worktree/);

  const clean = world();
  gitRepo(clean);
  const cleanRun = startRun(clean);
  finish(clean, cleanRun);
  assert.doesNotMatch(chain(clean, ["start", cleanRun, "--worktree"]), /warning/);
  done(clean);
  done(w);
});

const commitOn = (git, w, branch, file) => {
  git("checkout", "-q", "-b", branch);
  writeFileSync(join(w.proj, file), "y\n");
  git("add", ".");
  git("commit", "-q", "-m", file);
  return git("rev-parse", "HEAD").trim();
};

test("worktree: --worktree=<ref> bases the tree on that ref, whatever the live checkout has open", () => {
  const w = world();
  const git = gitRepo(w);
  const main = git("rev-parse", "HEAD").trim();
  git("tag", "v1");
  const feature = commitOn(git, w, "feature", "feature.txt");
  const runDir = startRun(w);
  finish(w, runDir);
  const out = chain(w, ["start", runDir, "--worktree=v1"]);
  const tree = join(realpathSync(w.proj), ".worktrees", basename(runDir));
  assert.match(out, new RegExp(`\\(base v1 ${main.slice(0, 7)}\\)`));
  assert.deepEqual(readState(runDir).worktree, { path: tree, branch: `chain/${basename(runDir)}`, base: main, baseRef: "v1", subdir: "" });
  assert.equal(existsSync(join(tree, "feature.txt")), false);
  assert.match(chain(w, ["status", runDir]), new RegExp(`base v1 ${main.slice(0, 7)}`));

  const second = startRun(w);
  call(w, 2, { sh: `touch '${join(second, "DONE")}'` });
  chain(w, ["start", second, `--worktree=${feature}`]);
  assert.equal(readState(second).worktree.base, feature);
  assert.equal(readState(second).worktree.baseRef, feature);
  done(w);
});

test("worktree: bare --worktree bases on the default branch, not the live checkout's open branch", () => {
  const w = world();
  const git = gitRepo(w);
  const main = git("rev-parse", "HEAD").trim();
  const feature = commitOn(git, w, "feature", "feature.txt");
  assert.notEqual(feature, main);
  const runDir = startRun(w);
  finish(w, runDir);
  const out = chain(w, ["start", runDir, "--worktree"]);
  const tree = join(realpathSync(w.proj), ".worktrees", basename(runDir));
  assert.match(out, new RegExp(`\\(base main ${main.slice(0, 7)}\\)`));
  assert.equal(readState(runDir).worktree.base, main);
  assert.equal(readState(runDir).worktree.baseRef, "main");
  assert.equal(git("-C", tree, "rev-parse", "HEAD").trim(), main);
  assert.equal(existsSync(join(tree, "feature.txt")), false);
  done(w);
});

test("worktree: bare --worktree prefers origin/HEAD, falls back to master, and refuses when none exists", () => {
  const w = world();
  const git = gitRepo(w);
  const feature = commitOn(git, w, "feature", "feature.txt");
  git("update-ref", "refs/remotes/origin/develop", feature);
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
  const runDir = startRun(w);
  finish(w, runDir);
  chain(w, ["start", runDir, "--worktree"]);
  assert.equal(readState(runDir).worktree.baseRef, "origin/develop");
  assert.equal(readState(runDir).worktree.base, feature);

  const m = world();
  const mg = gitRepo(m);
  mg("branch", "-m", "main", "master");
  const masterRun = startRun(m);
  finish(m, masterRun);
  chain(m, ["start", masterRun, "--worktree"]);
  assert.equal(readState(masterRun).worktree.baseRef, "master");

  const n = world();
  const ng = gitRepo(n);
  ng("branch", "-m", "main", "trunk");
  const noneRun = startRun(n);
  finish(n, noneRun);
  assert.throws(() => chain(n, ["start", noneRun, "--worktree"]), /no default branch found.*--worktree=<ref>/s);
  assert.equal(readState(noneRun).worktree, undefined);
  done(n);
  done(m);
  done(w);
});

test("worktree: an unresolvable --worktree=<ref> names the ref and leaves nothing behind", () => {
  const w = world();
  const git = gitRepo(w);
  const runDir = startRun(w);
  finish(w, runDir);
  assert.throws(() => chain(w, ["start", runDir, "--worktree=no-such-ref"]), /--worktree=no-such-ref: no-such-ref does not resolve to a commit/);
  assert.equal(git("branch", "--list", "chain/*").trim(), "");
  assert.equal(existsSync(join(w.proj, ".worktrees")), false);
  assert.equal(readState(runDir).worktree, undefined);
  done(w);
});

test("worktree: a space-separated ref is refused with the = form named", () => {
  const w = world();
  gitRepo(w);
  const runDir = startRun(w);
  finish(w, runDir);
  assert.throws(() => chain(w, ["start", runDir, "--worktree", "main"]), /only as --worktree=<ref>/);
  done(w);
});
