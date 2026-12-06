import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { torchMarkerRoot } from "../lib/torch-files.mjs";
import { findProjectRoot as torchRoot, ROOT_MARKERS } from "../../torch/lib/paths.mjs";

const rootMarkerAbove = (dir) => {
  for (let d = dirname(dir); ; d = dirname(d)) {
    if ([".git", ...ROOT_MARKERS].some((m) => existsSync(join(d, m)))) return d;
    if (dirname(d) === d) return null;
  }
};

test("chain's torch-file root and torch's project root agree on git, .engram, .torch, mixed and bare layouts", (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "chain-torch-root-")));
  try {
    const blocker = rootMarkerAbove(base);
    if (blocker) return t.skip(`${blocker} is above the temp dir and holds a root marker, so the walk would stop there`);
    const dir = (...parts) => { const d = join(base, ...parts); mkdirSync(d, { recursive: true }); return d; };
    dir("gitdir", ".git"); dir("gitdir", "a", "b");
    dir("gitfile", "a"); writeFileSync(join(base, "gitfile", ".git"), "gitdir: /elsewhere\n");
    dir("engram", ".engram"); dir("engram", "a", "b");
    dir("torch-only", ".torch"); dir("torch-only", "a", "b");
    dir("mixed", ".git"); dir("mixed", "inner", ".engram"); dir("mixed", "inner", "deep");
    dir("markers", ".engram"); dir("markers", "inner", ".torch"); dir("markers", "inner", "deep");
    dir("bare", "a", "b");
    const cwds = [
      join(base, "gitdir"), join(base, "gitdir", "a", "b"), join(base, "gitfile", "a"),
      join(base, "engram", "a", "b"), join(base, "torch-only", "a", "b"),
      join(base, "mixed", "inner", "deep"), join(base, "markers", "inner", "deep"), join(base, "bare", "a", "b"),
    ];
    for (const cwd of cwds) assert.equal(torchMarkerRoot(cwd), torchRoot(cwd), cwd);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
