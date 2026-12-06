import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as engramText from "../lib/app-text.mjs";
import * as chainText from "../../chain/lib/text.mjs";
import * as engramPaths from "../lib/app-paths-config.mjs";
import * as chainPaths from "../../chain/lib/paths.mjs";

const TORCH_TERMINAL_WAVE = new URL("../../torch/lib/terminal-wave.mjs", import.meta.url);
const CHAIN_TERMINAL_WAVE = new URL("../../chain/lib/terminal-wave.mjs", import.meta.url);

test("chain's text helpers are the engram text helpers", () => {
  for (const name of ["deriveTitle", "slugify", "parseFrontmatter"]) assert.equal(chainText[name].toString(), engramText[name].toString(), name);
  const body = "/goal Handoff: Fix the parser — and then some very long trailing words that must be clipped somewhere";
  assert.equal(chainText.deriveTitle(body), engramText.deriveTitle(body));
  assert.equal(chainText.deriveTitle(""), engramText.deriveTitle(""));
  assert.equal(chainText.slugify("A B/c d e f g h"), engramText.slugify("A B/c d e f g h"));
  const raw = "---\ntitle: T\nrun: app/1\nflag: true\n---\nbody\n";
  assert.deepEqual(chainText.parseFrontmatter(raw), engramText.parseFrontmatter(raw));
  assert.equal(chainText.parseFrontmatter(raw).fm.flag, "true");
});

test("chain's project root and config lookups match engram's, .engram markers included", () => {
  assert.equal(chainPaths.findProjectRoot.toString(), engramPaths.findProjectRoot.toString());
  const base = mkdtempSync(join(tmpdir(), "chain-paths-parity-"));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
    mkdirSync(join(base, "cfg", "engram"), { recursive: true });
    writeFileSync(join(base, "cfg", "engram", "config.json"), JSON.stringify({ probe: { shared: "global", g: 1 } }));
    const gitRoot = join(base, "git");
    mkdirSync(join(gitRoot, ".git", "sub"), { recursive: true });
    const markerRoot = join(base, "marker");
    mkdirSync(join(markerRoot, ".engram"), { recursive: true });
    mkdirSync(join(markerRoot, "deep", "er"), { recursive: true });
    writeFileSync(join(markerRoot, ".engram", "config.json"), JSON.stringify({ probe: { shared: "project" } }));
    const bare = join(base, "bare");
    mkdirSync(bare);
    for (const cwd of [gitRoot, join(gitRoot, ".git", "sub"), markerRoot, join(markerRoot, "deep", "er"), bare]) {
      assert.equal(chainPaths.findProjectRoot(cwd), engramPaths.findProjectRoot(cwd), cwd);
      const section = (m) => m.configSection({ key: "probe", defaults: { shared: "default" } })(cwd);
      assert.deepEqual(section(chainPaths), section(engramPaths), cwd);
    }
    assert.equal(chainPaths.configDir(), engramPaths.configDir());
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(base, { recursive: true, force: true });
  }
});

test("chain's terminal-wave is torch's terminal-wave", { skip: !existsSync(TORCH_TERMINAL_WAVE) && "no torch sibling" }, () => {
  assert.equal(readFileSync(CHAIN_TERMINAL_WAVE, "utf8"), readFileSync(TORCH_TERMINAL_WAVE, "utf8"));
});

const TORCH_PROJECT_KEY = new URL("../../torch/lib/project-key.mjs", import.meta.url);
const CHAIN_PROJECT_KEY = new URL("../../chain/lib/project-key.mjs", import.meta.url);

test("chain's project-key is torch's project-key", { skip: !existsSync(TORCH_PROJECT_KEY) && "no torch sibling" }, () => {
  assert.equal(readFileSync(CHAIN_PROJECT_KEY, "utf8"), readFileSync(TORCH_PROJECT_KEY, "utf8"));
});

for (const file of ["paths-config.mjs", "torch-forward.mjs"]) {
  const ENGRAM_COPY = new URL(`../../engram/lib/${file}`, import.meta.url);
  const DASHBOARD_COPY = new URL(`../lib/${file}`, import.meta.url);
  test(`dashboard's ${file} is engram's ${file}`, { skip: !existsSync(ENGRAM_COPY) && "no engram sibling" }, () => {
    assert.equal(readFileSync(DASHBOARD_COPY, "utf8"), readFileSync(ENGRAM_COPY, "utf8"));
  });
}
