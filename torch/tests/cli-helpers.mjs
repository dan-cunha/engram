// torch CLI helpers: spawn bin/torch against a temp global+project store.
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { projectKey } from "../lib/project-key.mjs";

export const BIN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "bin", "torch");

export function env() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "torch-cli-")));
  const cfg = join(base, "cfg");
  const proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  return { base, cfg, proj };
}
export const savedDir = (e) => join(e.cfg, "torch", "saved", projectKey(e.proj));
export const retiredDir = (e) => join(e.cfg, "torch", "retired", projectKey(e.proj));

export function tc(e, args, input, extraEnv = {}) {
  return execFileSync(BIN, args, {
    cwd: e.proj, input: input || "",
    env: { ...process.env, HOME: e.base, CLAUDE_CONFIG_DIR: e.cfg, ...extraEnv },
    encoding: "utf8",
  });
}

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
// stdout is the pasteable skeleton; the stderr scaffolding must never leak into it.
export function draft(e, args, { sessionEnv = "", cwd = e.proj } = {}) {
  const r = spawnSync(BIN, ["draft", ...args], {
    cwd, encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: e.cfg, CLAUDE_CODE_SESSION_ID: sessionEnv },
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
}
