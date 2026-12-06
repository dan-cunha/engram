#!/usr/bin/env node
// SessionStart memory loader: prints each store's INDEX.md whole. Never throws into the session.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globalStoreDir, projectStoreDir } from "../lib/paths-config.mjs";
import { ensureIndexLines } from "../lib/memory-index.mjs";

function readEvent() {
  try { return JSON.parse(readFileSync(0, "utf8") || "{}"); } catch { return {}; }
}

function section(name, storeDir) {
  try {
    const dir = resolve(storeDir());
    const lines = ensureIndexLines(dir);
    const heading = `## ${name} — ${dir}/<name>.md; open if its line is relevant`;
    return lines.length ? `${heading}\n${lines.join("\n")}` : null;
  } catch {
    return null;
  }
}

function main() {
  const event = readEvent();
  const hookEventName = event.hook_event_name || "SessionStart";
  if (hookEventName !== "SessionStart") return;

  const sections = [
    section("global", globalStoreDir),
    section("project", () => projectStoreDir(event.cwd || process.cwd())),
  ].filter(Boolean);
  if (!sections.length) return;

  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName, additionalContext: ["# engram", ...sections].join("\n\n") },
  }));
}

try { main(); } catch { process.exit(0); }
