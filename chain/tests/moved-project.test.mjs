import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { world, done, BIN } from "./chain-helpers.mjs";
import { adoptMovedProject } from "../lib/migrate-keys.mjs";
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
