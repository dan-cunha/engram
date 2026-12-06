#!/usr/bin/env node
// SessionStart memory loader: prints each store's INDEX.md whole. Never throws into the session.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { sep } from "node:path";
import { globalStoreDir, projectStoreDir } from "../lib/paths-config.mjs";
import { ensureIndexLines } from "../lib/memory-index.mjs";

function readEvent() {
  try { return JSON.parse(readFileSync(0, "utf8") || "{}"); } catch { return {}; }
}

function withHomeAsTilde(dir) {
  const home = homedir();
  return dir === home || dir.startsWith(home + sep) ? `~${dir.slice(home.length)}` : dir;
}

function section(name, storeDir) {
  try {
    const dir = storeDir();
    const lines = ensureIndexLines(dir);
    const heading = `## ${name} — ${withHomeAsTilde(dir)}/<slug>.md; open if its line is relevant`;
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
