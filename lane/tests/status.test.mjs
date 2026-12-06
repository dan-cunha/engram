import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "bin", "lane");

function runStatus(configDir) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir };
  delete env.LANE_RULES_DIR;
  delete env.LANE_STYLE_DIR;
  const r = spawnSync(BIN, ["status"], { encoding: "utf8", env });
  if (r.error) throw r.error;
  if (r.status === null || r.status > 1) throw new Error(`lane status exited ${r.status ?? r.signal}: ${r.stderr}`);
  return r.stdout;
}

function laneStatus(settings) {
  const dir = mkdtempSync(join(tmpdir(), "lane-status-"));
  try {
    writeFileSync(join(dir, "settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings));
    return runStatus(dir).split("\n").find((l) => l.startsWith("plugin"));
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

test("status counts a truthy non-boolean enabledPlugins value as enabled and prints it", () => {
  assert.match(laneStatus({ enabledPlugins: { "lane@engram": 1 } }), /ok\s.*"lane@engram"\] 1/);
});

test("status text fallback reports a disabled lane entry as found but disabled", () => {
  const line = laneStatus('{ // comment\n "enabledPlugins": { "lane@engram": false } }');
  assert.match(line, /MISS.*"lane@engram"\] false/);
});

test("status says the settings file was not found when it does not exist", () => {
  const dir = mkdtempSync(join(tmpdir(), "lane-status-"));
  try {
    const line = runStatus(dir).split("\n").find((l) => l.startsWith("plugin"));
    assert.match(line, /MISS.*settings file not found at .*settings\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
