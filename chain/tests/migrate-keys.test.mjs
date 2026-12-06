import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { world, done, BIN } from "./chain-helpers.mjs";
import { migrateProjectKeys } from "../lib/migrate-keys.mjs";
import { projectKey } from "../lib/project-key.mjs";
import { chainRoot, autotorchRoot } from "../lib/run-layout.mjs";
import { savedRoot, retiredRoot } from "../lib/torch-files.mjs";

const CLI_PATH = fileURLToPath(new URL("../lib/cli.mjs", import.meta.url));

const project = (w, parent) => {
  const dir = join(w.base, parent, "site");
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
};

const legacyRun = (root, name, cwd, extra = {}) => {
  const dir = join(root, "site", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run.json"), JSON.stringify({ cwd, goal: "g", ...extra }));
  return dir;
};

const legacyRunAt = (root, folder, name, cwd) => {
  const dir = join(root, folder, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run.json"), JSON.stringify({ cwd, goal: "g" }));
};

const legacyTorch = (root, name, projectDir) => {
  const dir = join(root, "site");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.md`), `---\ntitle: ${name}\nname: ${name}\n${projectDir ? `project: ${projectDir}\n` : ""}---\nbody\n`);
};

const names = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);

test("a legacy saved and retired folder splits per torch by its project: line, never whole to one project", () => {
  const w = world();
  const a = project(w, "a");
  const b = project(w, "b");
  for (const root of [savedRoot(), retiredRoot()]) {
    legacyTorch(root, "wip", a);
    legacyTorch(root, "fix", b);
    const lines = migrateProjectKeys();
    assert.deepEqual(names(join(root, projectKey(a))), ["wip.md"]);
    assert.deepEqual(names(join(root, projectKey(b))), ["fix.md"]);
    assert.equal(existsSync(join(root, "site")), false);
    assert.equal(lines.filter((l) => l.startsWith("moved ")).length, 2);
  }
  done(w);
});

test("a legacy chain and autotorch folder splits per run by run.json cwd, and runs, saved and retired torches of one project share a key", () => {
  const w = world();
  const a = project(w, "a");
  const b = project(w, "b");
  mkdirSync(join(a, "src", "deep"), { recursive: true });
  legacyRun(chainRoot(), "20260101-000000", join(a, "src", "deep"));
  legacyRun(chainRoot(), "20260102-000000", b);
  legacyRun(autotorchRoot(), "20260103-000000-auto", a, { kind: "autotorch" });
  legacyTorch(savedRoot(), "wip", a);
  legacyTorch(retiredRoot(), "old", a);
  migrateProjectKeys();
  const key = projectKey(a);
  assert.deepEqual(names(join(chainRoot(), key)), ["20260101-000000"]);
  assert.deepEqual(names(join(chainRoot(), projectKey(b))), ["20260102-000000"]);
  assert.deepEqual(names(join(autotorchRoot(), key)), ["20260103-000000-auto"]);
  assert.deepEqual(names(join(savedRoot(), key)), ["wip.md"]);
  assert.deepEqual(names(join(retiredRoot(), key)), ["old.md"]);
  for (const root of [chainRoot(), autotorchRoot(), savedRoot(), retiredRoot()]) assert.equal(existsSync(join(root, "site")), false);
  done(w);
});

test("a second migrate finds nothing to do", () => {
  const w = world();
  const a = project(w, "a");
  legacyRun(chainRoot(), "20260101-000000", a);
  legacyTorch(savedRoot(), "wip", a);
  assert.notDeepEqual(migrateProjectKeys(), ["nothing to migrate"]);
  assert.deepEqual(migrateProjectKeys(), ["nothing to migrate"]);
  done(w);
});

test("an item with no project, a gone path or a taken destination stays in the legacy folder and is listed", () => {
  const w = world();
  const a = project(w, "a");
  const gone = join(w.base, "gone", "site");
  legacyTorch(savedRoot(), "anon", null);
  legacyTorch(savedRoot(), "moved", gone);
  legacyTorch(savedRoot(), "taken", a);
  legacyRun(chainRoot(), "20260101-000000", gone);
  legacyRun(chainRoot(), "20260102-000000", a);
  mkdirSync(join(savedRoot(), projectKey(a)), { recursive: true });
  writeFileSync(join(savedRoot(), projectKey(a), "taken.md"), "mine");
  const lines = migrateProjectKeys();
  assert.deepEqual(names(join(savedRoot(), "site")), ["anon.md", "moved.md", "taken.md"]);
  assert.equal(readFileSync(join(savedRoot(), projectKey(a), "taken.md"), "utf8"), "mine");
  assert.deepEqual(names(join(chainRoot(), "site")), ["20260101-000000"]);
  assert.deepEqual(names(join(chainRoot(), projectKey(a))), ["20260102-000000"]);
  assert.match(lines.join("\n"), /not moved torch\/saved\/site\/anon\.md: no project recorded/);
  assert.match(lines.join("\n"), /not moved torch\/saved\/site\/moved\.md: recorded project .* no longer exists/);
  assert.match(lines.join("\n"), /not moved torch\/saved\/site\/taken\.md: .* already exists/);
  assert.match(lines.join("\n"), /not moved chain\/site\/20260101-000000: recorded cwd .* no longer exists/);
  done(w);
});

test("a folder is already keyed only when its name is the computed key: a torch naming another project leaves it for that project's folder", () => {
  const w = world();
  const a = project(w, "a");
  const b = project(w, "b");
  const dir = join(savedRoot(), projectKey(a));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "mine.md"), `---\nname: mine\nproject: ${a}\n---\nbody\n`);
  writeFileSync(join(dir, "stray.md"), `---\nname: stray\nproject: ${b}\n---\nbody\n`);
  assert.deepEqual(migrateProjectKeys(), [`moved torch/saved/${projectKey(a)} -> torch/saved/${projectKey(b)}: stray.md`]);
  assert.deepEqual(names(dir), ["mine.md"]);
  assert.deepEqual(migrateProjectKeys(), ["nothing to migrate"]);
  done(w);
});

test("a legacy folder whose project name ends in eight hex digits still gets its not-moved reasons and its torches moved", () => {
  const w = world();
  const dated = join(w.base, "x", "release-20261206");
  mkdirSync(join(dated, ".git"), { recursive: true });
  const dir = join(savedRoot(), "release-20261206");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "anon.md"), "---\nname: anon\n---\nbody\n");
  writeFileSync(join(dir, "gone.md"), `---\nname: gone\nproject: ${join(w.base, "gone", "release-20261206")}\n---\nbody\n`);
  writeFileSync(join(dir, "wip.md"), `---\nname: wip\nproject: ${dated}\n---\nbody\n`);
  const text = migrateProjectKeys().join("\n");
  assert.match(text, /not moved torch\/saved\/release-20261206\/anon\.md: no project recorded/);
  assert.match(text, /not moved torch\/saved\/release-20261206\/gone\.md: recorded project .* no longer exists/);
  assert.deepEqual(names(join(savedRoot(), projectKey(dated))), ["wip.md"]);
  done(w);
});

test("a genuinely keyed folder holding gone-path items is not listed again by a second migrate", () => {
  const w = world();
  const goneRoot = join(w.base, "gone", "site");
  const keyed = projectKey(goneRoot);
  legacyRunAt(chainRoot(), keyed, "20260101-000000", join(goneRoot, "src"));
  mkdirSync(join(savedRoot(), keyed), { recursive: true });
  writeFileSync(join(savedRoot(), keyed, "old.md"), `---\nname: old\nproject: ${goneRoot}\n---\nbody\n`);
  assert.deepEqual(migrateProjectKeys(), ["nothing to migrate"]);
  done(w);
});

test("a legacy torch folder left holding only non-torch files is kept, never deleted, and prints no line", () => {
  const w = world();
  const a = project(w, "a");
  const dir = join(savedRoot(), "site");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".DS_Store"), "x");
  assert.deepEqual(migrateProjectKeys(), ["nothing to migrate"]);
  legacyTorch(savedRoot(), "wip", a);
  assert.deepEqual(migrateProjectKeys(), [`moved torch/saved/site -> torch/saved/${projectKey(a)}: wip.md`]);
  assert.deepEqual(names(dir), [".DS_Store"]);
  done(w);
});

test("plain migrate rewrites no recorded path", () => {
  const w = world();
  const a = project(w, "a");
  const src = join(a, "src");
  mkdirSync(src);
  legacyRun(chainRoot(), "20260101-000000", src);
  legacyTorch(savedRoot(), "wip", a);
  migrateProjectKeys();
  assert.equal(JSON.parse(readFileSync(join(chainRoot(), projectKey(a), "20260101-000000", "run.json"), "utf8")).cwd, src);
  assert.match(readFileSync(join(savedRoot(), projectKey(a), "wip.md"), "utf8"), new RegExp(`\\nproject: ${a}\\n`));
  done(w);
});

test("chain migrate refuses while a driver is live, exits 1 and moves nothing in any root", () => {
  const w = world();
  const a = project(w, "a");
  const live = legacyRun(chainRoot(), "20260101-000000", a);
  legacyTorch(savedRoot(), "wip", a);
  legacyRun(autotorchRoot(), "20260102-000000-auto", a, { kind: "autotorch" });
  const driver = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", CLI_PATH, "start", live], { stdio: "ignore" });
  try {
    writeFileSync(join(live, "driver.pid"), `${driver.pid}\n`);
    const r = spawnSync(BIN, ["migrate"], { cwd: w.proj, env: process.env, encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /is live, so nothing was moved/);
    assert.equal(r.stdout, "");
    assert.deepEqual(names(join(chainRoot(), "site")), ["20260101-000000"]);
    assert.deepEqual(names(join(savedRoot(), "site")), ["wip.md"]);
    assert.deepEqual(names(join(autotorchRoot(), "site")), ["20260102-000000-auto"]);
  } finally {
    driver.kill();
  }
  done(w);
});

test("chain migrate prints one line per moved group and exits 0", () => {
  const w = world();
  const a = project(w, "a");
  legacyRun(chainRoot(), "20260101-000000", a);
  legacyRun(chainRoot(), "20260102-000000", a);
  const r = spawnSync(BIN, ["migrate"], { cwd: w.proj, env: process.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `moved chain/site -> chain/${projectKey(a)}: 20260101-000000, 20260102-000000\n`);
  done(w);
});
