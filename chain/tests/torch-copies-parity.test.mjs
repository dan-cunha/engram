import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const CHAIN_LIB = new URL("../lib/", import.meta.url);
const TORCH_LIB = new URL("../../torch/lib/", import.meta.url);
const SHARED_FILES = ["open-tasks.mjs", "pane-pending.mjs", "invoked-directly.mjs"];

for (const file of SHARED_FILES) {
  test(`chain's ${file} is torch's ${file}`, { skip: !existsSync(TORCH_LIB) && "no torch sibling" }, () => {
    assert.equal(readFileSync(new URL(file, CHAIN_LIB), "utf8"), readFileSync(new URL(file, TORCH_LIB), "utf8"));
  });
}
