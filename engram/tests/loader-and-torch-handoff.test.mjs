import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOADER = resolve(HERE, "..", "loader", "loader.mjs");
const TORCH_ROOT = resolve(HERE, "..", "..", "torch");
const TORCH_BIN = join(TORCH_ROOT, "bin", "torch");
const HANDOFF = join(TORCH_ROOT, "hooks", "session-handoff.mjs");
const TORCH = "# t\n## Next\nSay hi.\n";
const PANE = { TMUX_PANE: "%7" };
const PANE_VARS = ["WAVETERM_BLOCKID", "TMUX_PANE", "TERM_SESSION_ID", "ITERM_SESSION_ID"];

function scaffold() {
  const base = mkdtempSync(join(tmpdir(), "engram-loader-handoff-"));
  const cfg = join(base, "cfg");
  const proj = realpathSync(base) + "/proj";
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(join(cfg, "engram"), { recursive: true });
  return { base, cfg, proj };
}

function paneEnv(s) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: s.cfg };
  for (const v of PANE_VARS) delete env[v];
  return { ...env, ...PANE };
}

function sessionStartOutput(script, s) {
  const r = spawnSync(process.execPath, [script], { input: JSON.stringify({ hook_event_name: "SessionStart", source: "clear", cwd: s.proj }), env: paneEnv(s), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

test("a non-empty store and a pending torch arrive from separate hooks: memory never claims or carries the torch", { skip: !existsSync(TORCH_ROOT) }, () => {
  const s = scaffold();
  writeFileSync(join(s.cfg, "engram", "core-identity.md"), `---\nname: core-identity\ntype: identity\nscope: global\nttl: live\nlast_verified: ${new Date().toISOString().slice(0, 10)}\n---\nSam — terse.\n`);
  const pended = spawnSync(TORCH_BIN, ["pend"], { cwd: s.proj, input: TORCH, env: paneEnv(s), encoding: "utf8" });
  assert.equal(pended.status, 0, pended.stderr);
  const memory = sessionStartOutput(LOADER, s);
  assert.ok(memory.hookSpecificOutput.additionalContext.includes("Sam — terse."));
  assert.ok(!memory.hookSpecificOutput.additionalContext.includes("Say hi."));
  assert.equal("systemMessage" in memory, false);
  const handoff = sessionStartOutput(HANDOFF, s);
  assert.ok(handoff.hookSpecificOutput.additionalContext.includes("Say hi."));
  assert.ok(!handoff.hookSpecificOutput.additionalContext.includes("Sam — terse."));
  rmSync(s.base, { recursive: true, force: true });
});
