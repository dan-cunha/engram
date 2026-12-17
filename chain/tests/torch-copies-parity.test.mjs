import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const CHAIN_LIB = new URL("../lib/", import.meta.url);
const TORCH_LIB = new URL("../../torch/lib/", import.meta.url);
const SHARED_FILES = ["open-tasks.mjs", "pane-pending.mjs", "invoked-directly.mjs"];

test("chain's torchFit copy measures the same as torch's", { skip: !existsSync(TORCH_LIB) && "no torch sibling" }, async () => {
  const chain = await import(new URL("torch-files.mjs", CHAIN_LIB));
  const torch = await import(new URL("torch.mjs", TORCH_LIB));
  const bodies = ["", "ab", "a\n\n b\n  \nc", Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n"), "x".repeat(4000)];
  for (const body of bodies) {
    for (const [cap, lineCap] of [[3, 2], [3500, 15], [100, null]]) assert.deepEqual(chain.torchFit(body, cap, lineCap), torch.torchFit(body, cap, lineCap), JSON.stringify([body.slice(0, 12), cap, lineCap]));
    assert.deepEqual(chain.torchFit(body, 3500), torch.torchFit(body, 3500));
  }
  assert.equal(chain.DEFAULT_MAX_TORCH_LINES, torch.PREPARE_DEFAULTS.max_torch_lines);
});

for (const file of SHARED_FILES) {
  test(`chain's ${file} is torch's ${file}`, { skip: !existsSync(TORCH_LIB) && "no torch sibling" }, () => {
    assert.equal(readFileSync(new URL(file, CHAIN_LIB), "utf8"), readFileSync(new URL(file, TORCH_LIB), "utf8"));
  });
}
