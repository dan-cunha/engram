#!/usr/bin/env node
// PostToolUse hook (Bash): the moment a command pends an auto torch (`torch --pend --auto`, run directly or through `engram torch`), an armed pane records
// that waiting torch in its pane state, so the arm survives a turn that never reaches Stop. A pane that is not armed at this moment carries nothing across /clear.
// Never throws into the session: any failure exits 0 silently.
import { readFileSync } from "node:fs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { peekPending } from "../lib/pane-pending.mjs";
import { pendHandoff, autofireConfig } from "../lib/autotorch.mjs";
import { autofireDisabled } from "./next-autofire.mjs";

const JUST_WRITTEN_MS = 30 * 1000;
const HEREDOC_BODY = /(<<-?\s*(['"]?)(\w+)\2)([^\n]*\n)[\s\S]*?\n[ \t]*\3[ \t]*(?=\n|$)/g;
const PENDS_AUTO = /(?:^|[\s;&|(/])torch\s+(?=[^\n;&|]*--pend(?![\w-]))(?=[^\n;&|]*--auto(?![\w-]))/m;

// Heredoc bodies are the torch and recap text, which may mention the flags without running them.
export const pendsAutoTorch = (command) => PENDS_AUTO.test(String(command ?? "").replace(HEREDOC_BODY, "$1$4"));

function main() {
  const input = JSON.parse(readFileSync(0, "utf8"));
  if (input.tool_name !== "Bash" || !pendsAutoTorch(input.tool_input?.command)) return;
  const env = process.env;
  const cwd = input.cwd || process.cwd();
  if (env.ENGRAM_CHAIN_RUN || autofireDisabled(env, autofireConfig(cwd))) return;
  const found = peekPending({ env });
  if (!found || found.rec.auto !== true || !(Date.now() - found.rec.ts < JUST_WRITTEN_MS)) return;
  pendHandoff({ body: found.rec.body, ts: found.rec.ts, env, sessionId: input.session_id, cwd });
}

if (invokedDirectly(import.meta.url)) {
  try { main(); } catch { process.exit(0); }
}
