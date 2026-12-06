import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { world, done, BIN } from "./chain-helpers.mjs";
import { adoptMovedProject, migrateProjectKeys } from "../lib/migrate-keys.mjs";
import { movedProjectNotice } from "../lib/moved-notice.mjs";
import { projectKey } from "../lib/project-key.mjs";
import { chainRoot, autotorchRoot } from "../lib/run-layout.mjs";
import { savedRoot, retiredRoot } from "../lib/torch-files.mjs";

const CLI_PATH = fileURLToPath(new URL("../lib/cli.mjs", import.meta.url));

const repo = (base, ...parts) => {
  const dir = join(base, ...parts);
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
};

const names = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);

const run = (root, folder, name, cwd, extra = {}) => {
  const dir = join(root, folder, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run.json"), JSON.stringify({ cwd, goal: "g", ...extra }));
  return dir;
};

const torch = (root, folder, name, project) => {
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, folder, `${name}.md`), `---\ntitle: ${name}\nname: ${name}\nproject: ${project}\n---\nbody\n`);
};

const movedWorld = () => {
  const w = world();
  const oldPath = join(w.base, "old", "app");
  const newPath = repo(w.base, "new", "app");
  return { w, oldPath, newPath, oldFolder: projectKey(oldPath), newKey: projectKey(newPath) };
};

test("notice offers a keyed folder whose recorded path is gone, once per old path, and nothing when the keyed folder exists", () => {
  const { w, oldPath, newPath, oldFolder, newKey } = movedWorld();
  run(chainRoot(), oldFolder, "20260101-000000", join(oldPath, "src"));
  run(autotorchRoot(), oldFolder, "20260102-000000-auto", oldPath, { kind: "autotorch" });
  const lines = movedProjectNotice(newPath);
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`^note: 2 stored items recorded at ${oldPath}, which no longer exists.*chain migrate --from ${oldPath}$`));
  mkdirSync(join(chainRoot(), newKey), { recursive: true });
  mkdirSync(join(autotorchRoot(), newKey), { recursive: true });
  assert.deepEqual(movedProjectNotice(newPath), []);
  done(w);
});

test("notice offers this project's unmigrated legacy items and never a same-named live project's", () => {
  const { w, newPath } = movedWorld();
  const other = repo(w.base, "elsewhere", "app");
  run(chainRoot(), "app", "20260101-000000", newPath);
  run(chainRoot(), "app", "20260102-000000", other);
  run(chainRoot(), projectKey(other), "20260103-000000", other);
  const lines = movedProjectNotice(newPath);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^note: 1 stored item in the legacy "app" storage folder .*chain migrate$/);
  done(w);
});

test("notice skips items with no recorded path and a live other project's keyed folder", () => {
  const { w, newPath } = movedWorld();
  const other = repo(w.base, "elsewhere", "app");
  run(chainRoot(), projectKey(other), "20260101-000000", other);
  mkdirSync(join(chainRoot(), projectKey(other), "20260102-000000"), { recursive: true });
  writeFileSync(join(chainRoot(), projectKey(other), "20260102-000000", "run.json"), "{}");
  assert.deepEqual(movedProjectNotice(newPath), []);
  done(w);
});

test("--from adopts runs and torches across all four roots, keeps a taken destination and a live project's items", () => {
  const { w, oldPath, newPath, oldFolder, newKey } = movedWorld();
  const other = repo(w.base, "elsewhere", "app");
  run(chainRoot(), oldFolder, "20260101-000000", join(oldPath, "src"));
  run(autotorchRoot(), "app", "20260102-000000-auto", oldPath, { kind: "autotorch" });
  torch(savedRoot(), oldFolder, "wip", oldPath);
  torch(retiredRoot(), oldFolder, "old", oldPath);
  torch(savedRoot(), oldFolder, "taken", oldPath);
  torch(savedRoot(), newKey, "taken", newPath);
  torch(savedRoot(), "app", "theirs", other);
  const lines = adoptMovedProject(oldPath, newPath);
  assert.deepEqual(names(join(chainRoot(), newKey)), ["20260101-000000"]);
  assert.deepEqual(names(join(autotorchRoot(), newKey)), ["20260102-000000-auto"]);
  assert.deepEqual(names(join(savedRoot(), newKey)), ["taken.md", "wip.md"]);
  assert.deepEqual(names(join(retiredRoot(), newKey)), ["old.md"]);
  assert.deepEqual(names(join(savedRoot(), oldFolder)), ["taken.md"]);
  assert.deepEqual(names(join(savedRoot(), "app")), ["theirs.md"]);
  assert.equal(existsSync(join(chainRoot(), oldFolder)), false);
  assert.equal(existsSync(join(autotorchRoot(), "app")), false);
  assert.ok(lines.includes(`moved chain/${oldFolder} -> chain/${newKey}: 20260101-000000`));
  assert.ok(lines.some((l) => l.startsWith(`not moved torch/saved/${oldFolder}/taken.md: `) && l.endsWith("already exists")));
  assert.deepEqual(movedProjectNotice(newPath), []);
  done(w);
});

test("--from refuses while the old path still exists and moves nothing", () => {
  const { w, newPath, oldFolder } = movedWorld();
  const live = repo(w.base, "live", "app");
  run(chainRoot(), oldFolder, "20260101-000000", live);
  assert.throws(() => adoptMovedProject(live, newPath), /still exists, so it is a live project and not a moved one/);
  assert.deepEqual(names(join(chainRoot(), oldFolder)), ["20260101-000000"]);
  done(w);
});

test("--from from the CLI refuses while a run is live, exits 1 and moves nothing", () => {
  const { w, oldPath, newPath, oldFolder } = movedWorld();
  const live = run(chainRoot(), oldFolder, "20260101-000000", oldPath);
  torch(savedRoot(), oldFolder, "wip", oldPath);
  const driver = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", CLI_PATH, "start", live], { stdio: "ignore" });
  try {
    writeFileSync(join(live, "driver.pid"), `${driver.pid}\n`);
    const r = spawnSync(BIN, ["migrate", "--from", oldPath], { cwd: newPath, env: process.env, encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /is live, so nothing was moved/);
    assert.equal(r.stdout, "");
    assert.deepEqual(names(join(savedRoot(), oldFolder)), ["wip.md"]);
  } finally {
    driver.kill();
  }
  done(w);
});

test("status prints the notice on stderr only, then --from adopts and the notice stops", () => {
  const { w, oldPath, newPath, oldFolder, newKey } = movedWorld();
  run(chainRoot(), oldFolder, "20260101-000000", oldPath);
  const status = (...args) => spawnSync(BIN, ["status", ...args], { cwd: newPath, env: process.env, encoding: "utf8" });
  const json = status("--json");
  assert.equal(json.status, 0, json.stderr);
  assert.equal(json.stdout, JSON.stringify({ runs: [] }) + "\n");
  assert.match(json.stderr, new RegExp(`^note: 1 stored item recorded at ${oldPath}.*chain migrate --from ${oldPath}\\n$`));
  const text = status();
  assert.equal(text.status, 1);
  assert.equal(text.stdout, "");
  assert.match(text.stderr, /^note: 1 stored item recorded at .*\nchain: no chain runs for /);
  const r = spawnSync(BIN, ["migrate", "--from", oldPath], { cwd: newPath, env: process.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `moved chain/${oldFolder} -> chain/${newKey}: 20260101-000000\n`);
  assert.equal(status("--json").stderr, "");
  done(w);
});

test("a notice never suggests a --from the adopt would refuse: a deleted subfolder under a live project is that project's unmigrated item", () => {
  const { w, newPath } = movedWorld();
  const other = repo(w.base, "elsewhere", "app");
  run(chainRoot(), "app", "20260101-000000", join(newPath, "pkg"));
  run(chainRoot(), "app", "20260102-000000", join(other, "pkg"));
  const lines = movedProjectNotice(newPath);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^note: 1 stored item in the legacy "app" storage folder .*chain migrate$/);
  for (const line of lines) {
    const from = line.match(/--from (\S+)/)?.[1];
    if (from) assert.equal(existsSync(from), false);
  }
  done(w);
});

test("plain migrate moves a run whose cwd subfolder is gone to the project that still holds it, and leaves another project's alone", () => {
  const { w, newPath, newKey } = movedWorld();
  const other = repo(w.base, "elsewhere", "app");
  run(chainRoot(), "app", "20260101-000000", join(newPath, "pkg"));
  run(chainRoot(), "app", "20260102-000000", join(other, "pkg"));
  assert.equal(movedProjectNotice(newPath).length, 1);
  const lines = migrateProjectKeys();
  assert.deepEqual(names(join(chainRoot(), projectKey(newPath))), ["20260101-000000"]);
  assert.deepEqual(names(join(chainRoot(), projectKey(other))), ["20260102-000000"]);
  assert.ok(lines.includes(`moved chain/app -> chain/${newKey}: 20260101-000000`));
  assert.deepEqual(movedProjectNotice(newPath), []);
  done(w);
});

test("migrate with a positional argument refuses and points at --from, moving nothing", () => {
  const { w, oldPath, newPath, oldFolder } = movedWorld();
  run(chainRoot(), oldFolder, "20260101-000000", oldPath);
  const r = spawnSync(BIN, ["migrate", oldPath], { cwd: newPath, env: process.env, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /migrate --from <old path>/);
  assert.deepEqual(names(join(chainRoot(), oldFolder)), ["20260101-000000"]);
  done(w);
});

test("--from rewrites what it moves: run cwd and worktree path are re-rooted, a torch's project: line is the new root and the rest is untouched", () => {
  const { w, oldPath, newPath, oldFolder, newKey } = movedWorld();
  const worktree = { path: join(oldPath, ".worktrees", "x"), branch: "b", base: "abc", subdir: "src" };
  const chainRun = run(chainRoot(), oldFolder, "20260101-000000", join(oldPath, "src"), { worktree });
  const auto = run(autotorchRoot(), oldFolder, "20260102-000000-auto", oldPath, { kind: "autotorch" });
  const body = `---\ntitle: wip\nname: wip\nscope: project\nproject: ${oldPath}\nrun: app/20260101-000000\n---\nmentions project: ${oldPath}\n`;
  mkdirSync(join(savedRoot(), oldFolder), { recursive: true });
  writeFileSync(join(savedRoot(), oldFolder, "wip.md"), body);
  adoptMovedProject(oldPath, newPath);
  const movedRun = JSON.parse(readFileSync(join(chainRoot(), newKey, "20260101-000000", "run.json"), "utf8"));
  assert.equal(movedRun.cwd, join(newPath, "src"));
  assert.deepEqual(movedRun.worktree, { ...worktree, path: join(newPath, ".worktrees", "x") });
  assert.equal(movedRun.goal, "g");
  assert.equal(JSON.parse(readFileSync(join(autotorchRoot(), newKey, "20260102-000000-auto", "run.json"), "utf8")).cwd, newPath);
  assert.equal(readFileSync(join(savedRoot(), newKey, "wip.md"), "utf8"), body.replace(`\nproject: ${oldPath}\nrun`, `\nproject: ${newPath}\nrun`));
  assert.equal(existsSync(chainRun), false);
  assert.equal(existsSync(auto), false);
  done(w);
});

test("--from finds items recorded under a canonical spelling of the old path that the user typed another way", () => {
  const w = world();
  const real = join(w.base, "real");
  mkdirSync(real);
  symlinkSync(real, join(w.base, "link"));
  const recorded = join(realpathSync(real), "old", "app");
  const typed = join(w.base, "link", "old", "app");
  const newPath = repo(w.base, "new", "app");
  run(chainRoot(), "app", "20260101-000000", join(recorded, "src"));
  const lines = adoptMovedProject(typed, newPath);
  assert.deepEqual(lines, [`moved chain/app -> chain/${projectKey(newPath)}: 20260101-000000`]);
  done(w);
});

test("--from matches a differently cased spelling of the old path on a case-insensitive volume", (t) => {
  const w = world();
  const probe = join(w.base, "CaseProbe");
  mkdirSync(probe);
  if (!existsSync(join(w.base, "caseprobe"))) {
    done(w);
    return t.skip("case-sensitive volume");
  }
  const newPath = repo(w.base, "new", "app");
  run(chainRoot(), "app", "20260101-000000", join(w.base, "Old", "App", "src"));
  const lines = adoptMovedProject(join(w.base, "old", "app"), newPath);
  assert.deepEqual(lines, [`moved chain/app -> chain/${projectKey(newPath)}: 20260101-000000`]);
  done(w);
});
