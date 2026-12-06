#!/usr/bin/env node
// Stop hook for one chain generation, registered per run through `claude --settings`.
// argv: <runDir> <generation> <cut-tokens>. Any failure allows the stop.
import { readFileSync, existsSync } from "node:fs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { lastContextTokens } from "../lib/context-tokens.mjs";
import { torchPath } from "../lib/run-layout.mjs";

const k = (n) => `${Math.round(n / 1000)}k`;

export function decide({ runDir, generation, cut, input }) {
  const torch = torchPath(runDir, generation);
  if (!(cut > 0) || existsSync(torch)) return null;
  const tokens = lastContextTokens(readFileSync(input.transcript_path, "utf8"));
  if (tokens === null || tokens < cut) return null;
  return {
    decision: "block",
    reason: `chain: context ${k(tokens)} ≥ cut ${k(cut)}. Run torch:prepare (normal mode; \`torch draft --session ${input.session_id}\`), then Write the torch to ${torch}. Nothing else this turn.`,
  };
}

export function main() {
  try {
    const [runDir, generation, cut] = process.argv.slice(2);
    const input = JSON.parse(readFileSync(0, "utf8"));
    const verdict = decide({ runDir, generation, cut: Number(cut), input });
    if (verdict) console.log(JSON.stringify(verdict));
  } catch {}
}

if (invokedDirectly(import.meta.url)) main();
