#!/usr/bin/env node
// SessionStart hook for the pending torch carried over /clear and the open-threads count.
// Arming auto-torch across /clear is autotorch-session.mjs's job; it reads pane state, not this torch, so the two hooks run in either order.
// Never throws into the session: any failure exits 0 silently.
import { readFileSync } from "node:fs";
import { claimPending } from "../lib/pending.mjs";
import { splitStashes } from "../lib/stash.mjs";

const TORCH_HEADER = "Torch carried from the previous session (via /torch then /clear). Its `## Next` runs on the first turn:";

function userTorchMessage({ body, recap }) {
  const torch = `Torch:\n${body}`;
  return recap.trim() ? `Last session: ${recap.trim()}\n\n${torch}` : torch;
}

function openThreadsLine(cwd) {
  let length;
  try { ({ length } = splitStashes(cwd).stashes); } catch { return ""; }
  return length ? `${length} open thread${length === 1 ? "" : "s"} — \`torch resume\` lists them` : "";
}

function claimPendingTorch({ source, cwd, env = process.env }) {
  return source === "clear" ? claimPending({ env, cwd }) : null;
}

function handoffOutput({ event, source, cwd, env = process.env }) {
  const pending = claimPendingTorch({ source, cwd, env });
  const torch = pending ? `${TORCH_HEADER}\n${pending.body}` : "";
  const additionalContext = [openThreadsLine(cwd), torch].filter(Boolean).join("\n");
  if (!additionalContext) return null;
  return {
    hookSpecificOutput: { hookEventName: event, additionalContext },
    ...(pending && { systemMessage: userTorchMessage(pending) }),
  };
}

function readEvent() {
  let stdin = "";
  try { stdin = readFileSync(0, "utf8"); } catch {}
  try { return JSON.parse(stdin || "{}"); } catch { return {}; }
}

function main() {
  const ev = readEvent();
  const event = ev.hook_event_name || "SessionStart";
  if (event !== "SessionStart") return;
  const output = handoffOutput({
    event,
    source: ev.source,
    cwd: ev.cwd || process.cwd(),
  });
  if (output) process.stdout.write(JSON.stringify(output));
}

try { main(); } catch { process.exit(0); }
