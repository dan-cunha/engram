import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveTitle } from "../lib/app-text.mjs";

test("deriveTitle: goal line, label-stripped, length-capped at a word boundary", () => {
  assert.equal(deriveTitle("# cut handoffs to torches\n\n## Next ..."), "cut handoffs to torches");
  assert.equal(deriveTitle("Handoff: PROJ-1 do the thing"), "PROJ-1 do the thing");
  assert.equal(deriveTitle("/goal Done when: PROJ-1 tests pass\n\nNext ..."), "PROJ-1 tests pass");
  const long = deriveTitle("# " + "alpha beta gamma delta ".repeat(6));
  assert.ok(long.length <= 57 && long.endsWith("…"), `capped with ellipsis: ${long}`);
  assert.ok(!long.includes("  "), "whitespace collapsed");
  assert.equal(deriveTitle(""), "untitled");
});
