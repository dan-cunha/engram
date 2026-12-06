#!/usr/bin/env node
// UserPromptSubmit + PostToolUse: at or past the pause cut, injects one pause line, at most once per user prompt; silent below it.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { tailOfFile } from "../lib/transcript-tail.mjs";

const DEFAULT_CUT = 150000;

function pauseCut() {
  const valid = [process.env.TORCH_PAUSE_TOKENS, process.env.LANE_PAUSE_TOKENS].find((v) => v && /^\d+$/.test(v));
  return valid ? Number(valid) : DEFAULT_CUT;
}

export function lastContextTokens(transcript) {
  const lines = transcript.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    let rec;
    try { rec = JSON.parse(lines[i]); } catch { continue; }
    if (rec.type !== "assistant" || rec.isSidechain || rec.message?.model === "<synthetic>") continue;
    const u = rec.message?.usage;
    if (!u) continue;
    const tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    if (tokens > 0) return tokens;
  }
  return null;
}

export function contextLine(tokens, cut) {
  if (tokens === null || cut <= 0) return null;
  const k = (n) => `${Math.round(n / 1000)}k`;
  if (tokens < cut) return null;
  return `torch: context ${k(tokens)} ≥ pause cut ${k(cut)} — finish everything the user's latest message authorized — every tool call, agent, and verification it needs, including every remaining instance of the same cause and the direct follow-through of what this turn changed — then close with \`Next:\` and stop; the user's go, or an armed Next auto-fire hook if the chain plugin is installed, runs it. Different work closes with Next 🔦 (new session). No torch unless the user asks.`;
}

function markerPath(sessionId) {
  const dir = process.env.TORCH_STATE_DIR || process.env.LANE_STATE_DIR || tmpdir();
  return join(dir, `torch-context-size-${String(sessionId).replace(/[^A-Za-z0-9_-]/g, "_")}`);
}

function writeMarker(sessionId, state) {
  writeFileSync(markerPath(sessionId), state);
}

// Returns true when this event should emit; records that a line was emitted for the current user prompt.
export function shouldEmit(event, sessionId, over) {
  if (!sessionId) return over;
  if (event === "UserPromptSubmit") {
    writeMarker(sessionId, over ? "warned" : "fresh");
    return over;
  }
  if (!over) return false;
  let state = "fresh";
  try { state = readFileSync(markerPath(sessionId), "utf8"); } catch {}
  if (state === "warned") return false;
  writeMarker(sessionId, "warned");
  return true;
}

function main() {
  let input;
  try { input = JSON.parse(readFileSync(0, "utf8")); } catch { return; }
  if (!input?.transcript_path) return;
  const event = input.hook_event_name || "UserPromptSubmit";
  let transcript;
  try { transcript = tailOfFile(input.transcript_path); } catch { return; }
  const line = contextLine(
    lastContextTokens(transcript),
    pauseCut(),
  );
  let emit;
  try { emit = shouldEmit(event, input.session_id, line !== null); } catch { emit = line !== null; }
  if (!emit) return;
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: line } }));
}

if (invokedDirectly(import.meta.url)) main();
