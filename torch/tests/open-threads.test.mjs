// The saved-torch count line: runs the real SessionStart handoff hook against temp stash dirs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { projectKey } from "../lib/project-key.mjs";

const HANDOFF = resolve(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "session-handoff.mjs");
const BIN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "bin", "torch");
const LIVE_SESSION_VARS = ["CLAUDE_ENV_FILE", "ENGRAM_PANE_SESSION", "ENGRAM_ROOT", "ENGRAM_CHAIN_RUN", "TMUX_PANE", "WAVETERM_BLOCKID", "TERM_SESSION_ID", "ITERM_SESSION_ID"];
const today = () => new Date().toISOString().slice(0, 10);

function stash(s, name, fm, body) {
  const dir = join(s.cfg, "torch", "saved", projectKey(s.proj));
  mkdirSync(dir, { recursive: true });
  const front = Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join("\n");
  writeFileSync(join(dir, `${name}.md`), `---\n${front}\n---\n${body}\n`);
}

function scaffold() {
  const base = mkdtempSync(join(tmpdir(), "engram-threads-"));
  const proj = join(base, "proj");
  const pstore = join(proj, ".engram");
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(pstore, { recursive: true });
  return { base, cfg: join(base, "config"), proj, pstore };
}

function hookEnv(s, extra = {}) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: s.cfg };
  for (const v of LIVE_SESSION_VARS) delete env[v];
  return { ...env, ...extra };
}

function run(s, source = "startup", extraEnv = {}) {
  const out = execFileSync("node", [HANDOFF], {
    input: JSON.stringify({ hook_event_name: "SessionStart", source, cwd: s.proj, session_id: "current" }),
    env: hookEnv(s, extraEnv),
    encoding: "utf8",
  });
  return out.trim() ? JSON.parse(out).hookSpecificOutput.additionalContext : "";
}

const frontmatter = (title, name, extra = {}) => ({ title, name, scope: "project", last_verified: today(), ttl: "30d", ...extra });

test("finished chain stashes are not listed as open threads; blocked ones are", () => {
  const s = scaffold();
  stash(s, "chain-blocked-a", frontmatter("chain blocked: a", "chain-blocked-a"), "# a\n\n## Next answer it");
  stash(s, "chain-done-legacy", frontmatter("chain done: legacy", "chain-done-legacy"), "# b\n\n## Next   none — chain done at generation 1, Done-when check passed; record only, nothing to resume");
  stash(s, "chain-done-marked", frontmatter("renamed done", "chain-done-marked", { kind: "chain-done" }), "# c\n\n## Next whatever");
  const ctx = run(s);
  assert.equal(ctx, "1 open thread — `torch resume` lists them");
  rmSync(s.base, { recursive: true, force: true });
});

test("open threads load as a count line only: no titles or names, absent when none", () => {
  const s = scaffold();
  assert.equal(run(s), "", "no line when there are no stashes");
  for (const n of ["alpha", "beta", "gamma"]) {
    stash(s, `slug-${n}`, frontmatter(`distinct ${n} title`, `slug-${n}`), `# ${n}\n\n## Next go`);
  }
  const ctx = run(s);
  assert.equal(ctx, "3 open threads — `torch resume` lists them");
  assert.ok(!/distinct|slug-/.test(ctx), "no stash title or name in the payload");
  rmSync(s.base, { recursive: true, force: true });
});

test("an unreadable stash drops only the count line; the pended torch is still delivered", () => {
  const s = scaffold();
  const pane = { TMUX_PANE: "%9" };
  execFileSync(BIN, ["pend"], { cwd: s.proj, input: "# t\n## Next\nSay hi.\n", env: hookEnv(s, pane) });
  mkdirSync(join(s.cfg, "torch", "saved", projectKey(s.proj), "broken.md"), { recursive: true });
  const ctx = run(s, "clear", pane);
  assert.ok(ctx.includes("## Next\nSay hi."), "the torch body survives the stash error");
  assert.ok(!ctx.includes("open thread"), "no count line when the stash dir cannot be read");
  rmSync(s.base, { recursive: true, force: true });
});
