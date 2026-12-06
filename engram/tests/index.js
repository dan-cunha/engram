// Entry for `node --test tests/`, which Node 22 resolves to this file instead of searching the directory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { NODE_TEST_CONTEXT, ...env } = process.env;

for (const f of readdirSync(here).filter((f) => f.endsWith(".test.mjs")).sort()) {
  test(f, () => {
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", join(here, f)], { env, encoding: "utf8" });
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 0, out);
  });
}
