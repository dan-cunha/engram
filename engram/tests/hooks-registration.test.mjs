import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const hooksJson = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "hooks.json"), "utf8"));

const sessionStartCommands = () => hooksJson.hooks.SessionStart.flatMap((entry) => entry.hooks.map((h) => h.command));

test("SessionStart registers the memory loader", () => {
  assert.ok(sessionStartCommands().some((c) => c.includes("${CLAUDE_PLUGIN_ROOT}/loader/loader.mjs")));
});

test("PreToolUse registers the guard on the write tools", () => {
  const entries = hooksJson.hooks.PreToolUse.filter((entry) => entry.hooks.some((h) => h.command.includes("${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs")));
  assert.equal(entries.length, 1);
});

test("hooks.json registers only the loader and the guard", () => {
  const commands = Object.values(hooksJson.hooks).flatMap((entries) => entries.flatMap((entry) => entry.hooks ?? [])).map((h) => h.command);
  assert.deepEqual(Object.keys(hooksJson.hooks).sort(), ["PreToolUse", "SessionStart"]);
  assert.equal(commands.length, 2);
  assert.ok(commands.every((c) => /loader\/loader\.mjs|hooks\/guard\.mjs/.test(c)));
});

test("hooks.json no longer registers the torch hooks that moved to the torch plugin", () => {
  const commands = Object.values(hooksJson.hooks).flatMap((entries) => entries.flatMap((entry) => entry.hooks ?? [])).map((h) => h.command);
  assert.ok(commands.every((c) => !/session-handoff\.mjs|torch-autoclear\.mjs/.test(c)));
});

test("hooks.json does not register chain-stop or chain-cut", () => {
  const commands = Object.values(hooksJson.hooks)
    .flatMap((entries) => entries.flatMap((entry) => entry.hooks ?? []))
    .filter((h) => h.type === "command")
    .map((h) => h.command);
  assert.ok(commands.length > 0);
  assert.ok(commands.every((c) => !/chain-(stop|cut)\.mjs/.test(c)));
});

test("every hook command appends the node fallback folders after the user's PATH", () => {
  const commands = Object.values(hooksJson.hooks).flatMap((entries) => entries.flatMap((entry) => entry.hooks ?? [])).map((h) => h.command);
  assert.ok(commands.length > 0);
  assert.ok(commands.every((c) => c.startsWith('PATH="${PATH:+$PATH:}')));
});
