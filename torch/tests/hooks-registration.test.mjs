import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const hooksJson = JSON.parse(readFileSync(resolve(ROOT, "hooks", "hooks.json"), "utf8"));

const commandsFor = (event) => hooksJson.hooks[event].flatMap((entry) => entry.hooks.map((h) => h.command));

test("SessionStart registers the handoff hook", () => {
  assert.ok(commandsFor("SessionStart").some((c) => c.includes("${CLAUDE_PLUGIN_ROOT}/hooks/session-handoff.mjs")));
});

test("Stop registers the autoclear hook", () => {
  assert.ok(commandsFor("Stop").some((c) => c.includes("${CLAUDE_PLUGIN_ROOT}/hooks/torch-autoclear.mjs")));
});

test("every registered hook command points at a file in torch/hooks", () => {
  const commands = Object.keys(hooksJson.hooks).flatMap(commandsFor);
  assert.ok(commands.length > 0);
  for (const command of commands) {
    const file = /\$\{CLAUDE_PLUGIN_ROOT\}\/(hooks\/[\w.-]+)/.exec(command)?.[1];
    assert.ok(file && existsSync(resolve(ROOT, file)), command);
  }
});

test("UserPromptSubmit and PostToolUse register the context-size hook", () => {
  for (const event of ["UserPromptSubmit", "PostToolUse"]) {
    assert.ok(commandsFor(event).some((c) => c.includes("${CLAUDE_PLUGIN_ROOT}/hooks/context-size.mjs")), event);
  }
});

test("every hook command appends the node fallback folders after the user's PATH", () => {
  const commands = Object.keys(hooksJson.hooks).flatMap(commandsFor);
  assert.ok(commands.length > 0);
  assert.ok(commands.every((c) => c.startsWith('PATH="${PATH:+$PATH:}')));
});
