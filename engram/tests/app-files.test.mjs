import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { APP_FILES } from "../lib/webapp.mjs";

const appDir = new URL("../lib/webapp/app/", import.meta.url);

test("every app fragment on disk is listed once in APP_FILES, and every listed file exists", () => {
  const onDisk = readdirSync(appDir).filter((f) => f.endsWith(".js")).map((f) => `app/${f}`).sort();
  assert.deepEqual([...APP_FILES].sort(), onDisk);
  assert.equal(new Set(APP_FILES).size, APP_FILES.length);
  for (const f of APP_FILES) assert.ok(existsSync(new URL(`../${f}`, appDir)), f);
});
