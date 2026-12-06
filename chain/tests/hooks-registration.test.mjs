import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const hooksJson = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));

const entriesFor = (event) => hooksJson.hooks[event] ?? [];
const commandsFor = (event) => entriesFor(event).flatMap((entry) => entry.hooks.map((h) => h.command));
const allCommands = () => Object.values(hooksJson.hooks).flatMap((entries) => entries.flatMap((entry) => entry.hooks ?? [])).map((h) => h.command);

test("SessionStart registers the auto-torch session hook", () => {
  assert.ok(commandsFor("SessionStart").some((c) => c.includes("${CLAUDE_PLUGIN_ROOT}/hooks/autotorch-session.mjs")));
});

test("PostToolUse registers the auto-torch pend hook on Bash", () => {
  const entries = entriesFor("PostToolUse").filter((entry) => entry.hooks.some((h) => h.command.includes("${CLAUDE_PLUGIN_ROOT}/hooks/autotorch-pend.mjs")));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].matcher, "Bash");
});

test("UserPromptSubmit registers the arm hook and Stop registers the auto-fire hook", () => {
  assert.ok(commandsFor("UserPromptSubmit").some((c) => c.includes("${CLAUDE_PLUGIN_ROOT}/hooks/auto-torch-arm.mjs")));
  assert.ok(commandsFor("Stop").some((c) => c.includes("${CLAUDE_PLUGIN_ROOT}/hooks/next-autofire.mjs")));
});

test("every registered command runs a hook file that exists in the chain plugin", () => {
  const files = allCommands().map((c) => /\$\{CLAUDE_PLUGIN_ROOT\}\/(hooks\/[\w-]+\.mjs)/.exec(c)?.[1]);
  assert.equal(files.length, 4);
  for (const file of files) assert.ok(file && existsSync(join(ROOT, file)), String(file));
});

test("hooks.json registers neither the memory loader and guard nor the per-run chain-stop and chain-cut hooks", () => {
  assert.ok(allCommands().every((c) => !/loader\.mjs|guard\.mjs|chain-(stop|cut)\.mjs/.test(c)));
});

test("every hook command appends the node fallback folders after the user's PATH", () => {
  const commands = allCommands();
  assert.ok(commands.length > 0);
  assert.ok(commands.every((c) => c.startsWith('PATH="${PATH:+$PATH:}')));
});
