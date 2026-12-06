// Fake glab / jira-api binaries, a throwaway repo and a throwaway torch store, for tests that run the gitlab-jira tracker adapter through the torch CLI.
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ADAPTER = resolve(HERE, "..", "adapters", "gitlab-jira", "tracker.mjs");
export const TORCH_BIN = resolve(HERE, "..", "..", "torch", "bin", "torch");
export const TORCH_ABSENT = !existsSync(TORCH_BIN);
export const MR_URL = "https://gitlab.example/grp/sub/proj/-/merge_requests";

const executable = (body) => `#!${process.execPath}\n${body}\n`;

const GLAB = `
const a = process.argv.slice(2);
if (a[0] === "mr") {
  const mode = process.env.STUB_MR_LIST;
  if (mode === "fail") { console.error("boom"); process.exit(1); }
  console.log(mode || "[]");
} else {
  const m = /merge_requests\\/(\\d+)$/.exec(a[a.length - 1]);
  const s = JSON.parse(process.env.STUB_MRS || "{}")[m[1]];
  if (!s) { console.error("404"); process.exit(1); }
  console.log(JSON.stringify({ state: s }));
}`;

const JIRA = `
const k = /\\/issue\\/([A-Z]+-\\d+)/.exec(process.argv[3])[1];
const s = JSON.parse(process.env.STUB_CARDS || "{}")[k];
if (!s) { console.error("404"); process.exit(1); }
console.log(JSON.stringify({ fields: { status: { name: s } } }));`;

export function stubBin(base) {
  const bin = join(base, "stubs");
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of [["glab", GLAB], ["jira-api", JIRA]]) {
    writeFileSync(join(bin, name), executable(body));
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

export function stubEnv(base, { mrs = {}, cards = {}, mrList } = {}) {
  return {
    ...process.env,
    HOME: base,
    PATH: `${stubBin(base)}:${process.env.PATH}`,
    STUB_MRS: JSON.stringify(mrs),
    STUB_CARDS: JSON.stringify(cards),
    ...(mrList === undefined ? {} : { STUB_MR_LIST: mrList }),
  };
}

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

export function torchStore() {
  const base = mkdtempSync(join(tmpdir(), "engram-gitlab-jira-"));
  const cfg = join(base, "cfg");
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  return { base, cfg, proj };
}
