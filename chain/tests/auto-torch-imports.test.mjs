import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LIB = resolve(dirname(fileURLToPath(import.meta.url)), "..", "lib");
const HOOKS = resolve(LIB, "..", "hooks");
const TORCH_HOOKS = resolve(LIB, "..", "..", "torch", "hooks");

const AUTO_TORCH_HOOKS = ["auto-torch-arm.mjs", "autotorch-session.mjs", "autotorch-pend.mjs"];

test("the auto-torch hooks read the waiting torch through chain's own pane-pending.mjs", () => {
  for (const name of AUTO_TORCH_HOOKS) assert.match(readFileSync(join(HOOKS, name), "utf8"), /from "\.\.\/lib\/pane-pending\.mjs"/, name);
});

test("the rest of the auto-torch code never imports pending.mjs", () => {
  const files = [join(HOOKS, "next-autofire.mjs"), join(LIB, "autotorch.mjs"), join(LIB, "autotorch-state.mjs"), join(LIB, "pane-pending.mjs")];
  for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), /from "[^"]*\/pending\.mjs"|from "\.\/pending\.mjs"/, file);
});

test("session-handoff imports neither the auto-torch state nor the auto-torch module", () => {
  const source = readFileSync(join(TORCH_HOOKS, "session-handoff.mjs"), "utf8");
  assert.doesNotMatch(source, /^import .*autotorch/m);
});
