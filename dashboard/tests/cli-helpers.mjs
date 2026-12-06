// dashboard CLI helpers: spawn bin/dashboard against a temp global+project store.
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { projectKey } from "../../chain/lib/project-key.mjs";

export const BIN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "bin", "dashboard");

export function env() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "engram-cli-")));
  const cfg = join(base, "cfg");
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  return { base, cfg, proj };
}
export const savedDir = (e) => join(e.cfg, "torch", "saved", projectKey(e.proj));

export function eng(e, args, input) {
  return execFileSync(BIN, args, {
    cwd: e.proj, input: input || "",
    env: { ...process.env, HOME: e.base, CLAUDE_CONFIG_DIR: e.cfg },
    encoding: "utf8",
  });
}

// A flag a command does not read must be named, not absorbed. The failure this
// guards against surfaced as "no body", which reads as a broken command.
export function engFail(e, args, input) {
  try {
    eng(e, args, input);
    return null;
  } catch (err) {
    return `${err.stdout || ""}${err.stderr || ""}`;
  }
}
// Output regardless of exit code — for commands whose success depends on the
// environment (a headless probe, a browser opener) but whose flags must parse.
export function engAny(e, args, input) {
  return engFail(e, args, input) ?? eng(e, args, input);
}

// ---- torch --draft ---------------------------------------------------------
// stdout is the pasteable skeleton; the stderr scaffolding must never leak into it.
export function seedTranscript(e, id, records, startCwd = e.proj) {
  const dir = join(e.cfg, "projects", startCwd.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
}
let toolSeq = 0;
export function tool(name, input) {
  return {
    type: "assistant", timestamp: new Date().toISOString(),
    message: { content: [{ type: "tool_use", id: `t${toolSeq++}`, name, input }] },
  };
}
export function torch(e, args, { sessionEnv = "", cwd = e.proj } = {}) {
  const r = spawnSync(BIN, ["torch", ...args], {
    cwd, encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: e.cfg, CLAUDE_CODE_SESSION_ID: sessionEnv },
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

export function engCode(e, args) {
  const r = spawnSync(BIN, args, {
    cwd: e.proj, input: "", encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: e.cfg },
  });
  return { code: r.status, out: r.stdout + r.stderr };
}
