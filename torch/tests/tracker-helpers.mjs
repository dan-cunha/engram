// A throwaway repo and fake tracker adapters. Run: node --test tests/
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

export function gitRepo(dir, { branch, remote = true }) {
  mkdirSync(dir, { recursive: true });
  const g = (...a) => execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { stdio: "ignore" });
  g("init", "-q", "-b", branch);
  writeFileSync(join(dir, "a.txt"), "a\n");
  g("add", "-A");
  g("commit", "-q", "-m", "seed");
  if (remote) g("remote", "add", "origin", "git@example.com:g/p.git");
  return dir;
}

export function fakeAdapter(path, body) {
  writeFileSync(path, `#!${process.execPath}\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}
