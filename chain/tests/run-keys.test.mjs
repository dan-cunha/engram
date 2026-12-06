import { test } from "node:test";
import assert from "node:assert/strict";
import { sameRunKey } from "../lib/run-keys.mjs";

const STAMP = "20261201-090000";

test("sameRunKey: equal keys name the same run", () => {
  assert.equal(sameRunKey(`site/${STAMP}`, `site/${STAMP}`), true);
  assert.equal(sameRunKey(`site-1a2b3c4d/${STAMP}`, `site-1a2b3c4d/${STAMP}`), true);
});

test("sameRunKey: a key stored under the bare folder name names the run now keyed by its project", () => {
  assert.equal(sameRunKey(`site/${STAMP}`, `site-1a2b3c4d/${STAMP}`), true);
});

test("sameRunKey: a different stamp or a different project name is a different run", () => {
  assert.equal(sameRunKey(`site/${STAMP}`, "site-1a2b3c4d/20261201-090001"), false);
  assert.equal(sameRunKey(`other/${STAMP}`, `site-1a2b3c4d/${STAMP}`), false);
});

test("sameRunKey: two keyed slugs of one project folder name, hashes apart, name the same run", () => {
  assert.equal(sameRunKey(`site-1a2b3c4d/${STAMP}`, `site-5e6f7a8b/${STAMP}`), true);
  assert.equal(sameRunKey(`site-1a2b3c4d/${STAMP}`, `site/${STAMP}`), true);
  assert.equal(sameRunKey(`site-1a2b3c4d/${STAMP}`, `other-5e6f7a8b/${STAMP}`), false);
  assert.equal(sameRunKey(`site-1a2b3c4d/${STAMP}`, "site-5e6f7a8b/20261201-090001"), false);
});

test("sameRunKey: a project name that itself ends in eight hex digits loses only the last suffix", () => {
  assert.equal(sameRunKey(`build-deadbeef/${STAMP}`, `build-deadbeef-1a2b3c4d/${STAMP}`), true);
  assert.equal(sameRunKey(`build/${STAMP}`, `build-deadbeef-1a2b3c4d/${STAMP}`), false);
});

test("sameRunKey: a missing or malformed stored key matches nothing", () => {
  assert.equal(sameRunKey(undefined, `site-1a2b3c4d/${STAMP}`), false);
  assert.equal(sameRunKey(null, `site-1a2b3c4d/${STAMP}`), false);
  assert.equal(sameRunKey("site", `site-1a2b3c4d/${STAMP}`), false);
});
