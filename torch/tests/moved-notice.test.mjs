import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { env, savedDir, BIN } from "./cli-helpers.mjs";
import { projectKey } from "../lib/project-key.mjs";

const stashAt = (dir, name, project) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.md`), `---\ntitle: ${name}\nname: ${name}\nproject: ${project}\n---\nbody\n`);
};

const torch = (e, ...args) => spawnSync(BIN, args, { cwd: e.proj, encoding: "utf8", env: { ...process.env, HOME: e.base, CLAUDE_CONFIG_DIR: e.cfg } });

test("stash ls and resume put the adopt notice on stderr for a moved project and leave stdout and --json alone", () => {
  const e = env();
  const oldPath = join(e.base, "old", "proj");
  const live = join(e.base, "other", "proj");
  mkdirSync(join(live, ".git"), { recursive: true });
  const saved = join(e.cfg, "torch", "saved");
  stashAt(join(saved, projectKey(oldPath)), "left-behind", oldPath);
  stashAt(join(saved, projectKey(live)), "not-mine", live);
  const expected = new RegExp(`^note: 1 stored item recorded at ${oldPath}, which no longer exists.*chain migrate --from ${oldPath}\\n`);

  const ls = torch(e, "stash", "ls");
  assert.equal(ls.status, 0, ls.stderr);
  assert.equal(ls.stdout, "no stashed torches\n");
  assert.match(ls.stderr, expected);
  assert.equal(ls.stderr.trim().split("\n").length, 1);

  const json = torch(e, "stash", "ls", "--json");
  assert.equal(json.stdout, "[]\n");
  assert.match(json.stderr, expected);

  const resume = torch(e, "resume", "left-behind");
  assert.equal(resume.status, 1);
  assert.match(resume.stderr, expected);

  assert.equal(torch(e, "stash", "ls", "--all").stderr, "");
  stashAt(savedDir(e), "mine", e.proj);
  assert.equal(torch(e, "stash", "ls").stderr, "");
  rmSync(e.base, { recursive: true, force: true });
});

test("a torch recorded in a deleted subfolder of this live project counts as this project's unmigrated item, with no --from suggested", () => {
  const e = env();
  const saved = join(e.cfg, "torch", "saved");
  stashAt(join(saved, "proj"), "deep", join(e.proj, "pkg"));
  const r = torch(e, "stash", "ls");
  assert.match(r.stderr, /^note: 1 stored item in the legacy "proj" storage folder .*chain migrate\n$/);
  assert.doesNotMatch(r.stderr, /--from/);
  rmSync(e.base, { recursive: true, force: true });
});
