import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "bin", "lane");

function laneStatus(settings) {
  const dir = mkdtempSync(join(tmpdir(), "lane-status-"));
  try {
    writeFileSync(join(dir, "settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings));
    const r = spawnSync(BIN, ["status"], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: dir } });
    return r.stdout.split("\n").find((l) => l.startsWith("plugin"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("status recognises lane under any marketplace and names it", () => {
  for (const id of ["lane@engram", "lane@local", "lane@some-fork"]) {
    const line = laneStatus({ enabledPlugins: { [id]: true } });
    assert.match(line, /ok\s/);
    assert.ok(line.includes(`"${id}"`), line);
  }
});

test("status prefers an enabled lane entry over a disabled one", () => {
  const line = laneStatus({ enabledPlugins: { "lane@local": false, "lane@engram": true } });
  assert.match(line, /ok\s.*"lane@engram"\] true/);
});

test("status reports a disabled lane entry as missing", () => {
  assert.match(laneStatus({ enabledPlugins: { "lane@engram": false } }), /MISS.*"lane@engram"\] false/);
});

test("status ignores other plugins whose id merely contains lane", () => {
  const line = laneStatus({ enabledPlugins: { "lane-tune@engram": true, "plane@engram": true } });
  assert.match(line, /MISS.*no enabledPlugins entry matching lane@<marketplace>/);
});

test("status falls back to a text match when settings.json is not valid JSON", () => {
  const line = laneStatus('{ // comment\n "enabledPlugins": { "lane@engram": true } }');
  assert.match(line, /ok\s.*"lane@engram"/);
});
