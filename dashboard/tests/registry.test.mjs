// Command registry tests — every command is declared once in lib/commands/ and
// the CLI and chain derive from it. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join, dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { env, eng } from "./cli-helpers.mjs";
import { COMMANDS, CMD_FLAGS, BOOL_FLAGS, USAGE, CMD_ALIASES, SUBCOMMAND_FLAGS } from "../lib/commands/index.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY_DIR = join(ROOT, "lib", "commands");

const flagTables = (c) => (c.subcommands ? Object.values(c.subcommands).map((s) => s.flags) : [c.flags]);

test("registry commands are the 11 CLI commands, each with usage and a unique order", () => {
  assert.deepEqual(COMMANDS.map((c) => c.name), [
    "dashboard", "api", "resume", "fit", "torch", "stash", "chain", "state", "config", "autotorch-state", "autotorch-root",
  ]);
  assert.equal(new Set(COMMANDS.map((c) => c.order)).size, COMMANDS.length);
  for (const c of COMMANDS) assert.equal(typeof c.usage, "string", `${c.name} has usage text`);
  assert.deepEqual(Object.keys(USAGE), COMMANDS.map((c) => c.name));
  assert.deepEqual(CMD_ALIASES, {});
});

test("every registry command has a handler in cli.mjs and every handler a registry command", () => {
  const source = readFileSync(join(ROOT, "lib", "cli.mjs"), "utf8");
  const block = source.match(/const HANDLERS = \{\n([\s\S]*?)\n\};/)[1];
  const handlers = [...block.matchAll(/^ {2}"?([a-z-]+)"?:/gm)].map((m) => m[1]);
  assert.deepEqual([...handlers].sort(), COMMANDS.map((c) => c.name).sort());
});

test("`dashboard <cmd> --help` and its aliases print the registry usage", () => {
  const e = env();
  for (const c of COMMANDS) {
    for (const name of [c.name, ...(c.aliases ?? [])]) {
      assert.equal(eng(e, [name, "--help"]), `${c.usage}\n`, `${name} --help`);
    }
  }
  rmSync(e.base, { recursive: true, force: true });
});

test("BOOL_FLAGS is the union of boolean flags plus help, and no flag is boolean in one command and valued in another", () => {
  assert.deepEqual([...BOOL_FLAGS].sort(), [
    "all", "always-on", "apply", "auto", "blocked", "detach", "draft", "help", "json", "no-mcp", "no-open", "pend", "prune", "worktree", "yes",
  ]);
  const kinds = {};
  for (const c of COMMANDS) for (const table of flagTables(c)) for (const [name, kind] of Object.entries(table)) (kinds[name] ??= new Set()).add(kind);
  for (const [name, set] of Object.entries(kinds)) {
    assert.ok([...set].every((k) => k === "bool" || k === "value"), `${name} kind`);
    assert.equal(set.size, 1, `--${name} is declared both bool and value`);
  }
});

test("flag allowlists derive from the declarations", () => {
  assert.deepEqual(CMD_FLAGS.stash.slice(0, 3), ["yes", "title", "name"]);
  assert.deepEqual(CMD_FLAGS.chain, ["goal", "name", "check", "torch", "no-mcp", "max-gens", "max-cost", "detach", "cut", "worktree", "json", "reason", "from"]);
  assert.deepEqual(SUBCOMMAND_FLAGS.chain, {
    new: ["goal", "name", "check", "torch", "no-mcp", "max-gens", "max-cost"],
    start: ["detach", "cut", "worktree", "max-gens", "max-cost"],
    status: ["json"], stop: [], answer: [], close: ["reason"], migrate: ["from"],
  });
});

test("registry modules import nothing outside lib/commands/ except the chain and torch lookups", () => {
  const APP_OWNED = new Set(["../chain-forward.mjs", "../torch-forward.mjs"]);
  const specifiersOf = (source) => [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]);
  const files = readdirSync(REGISTRY_DIR).filter((f) => f.endsWith(".mjs"));
  assert.ok(files.includes("index.mjs"));
  for (const file of files) {
    for (const spec of specifiersOf(readFileSync(join(REGISTRY_DIR, file), "utf8"))) {
      if (APP_OWNED.has(spec)) continue;
      assert.ok(spec.startsWith("./"), `${file} imports ${spec}`);
      assert.ok((resolve(REGISTRY_DIR, spec) + sep).startsWith(REGISTRY_DIR + sep), `${file} imports ${spec}`);
    }
  }
});

test("every declared command has flags or subcommands, and every name and alias is lowercase letters and hyphens", () => {
  for (const c of COMMANDS) {
    assert.ok(c.flags || c.subcommands, `${c.name} declares flags or subcommands`);
    for (const name of [c.name, ...(c.aliases ?? [])]) assert.match(name, /^[a-z][a-z-]*$/, `${c.name}: ${name}`);
  }
});
