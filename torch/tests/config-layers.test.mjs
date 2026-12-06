// How torch's config sections layer project over global over defaults, and how engram's config files stand in until a torch file has the section. Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, utimesSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { env, tc } from "./cli-helpers.mjs";
import { prepareConfig, PREPARE_DEFAULTS } from "../lib/prepare-config.mjs";
import { trackerConfig, stashConfig } from "../lib/tracker.mjs";

let base, cwd, priorConfigDir;
before(() => {
  base = mkdtempSync(join(tmpdir(), "torch-layers-"));
  cwd = join(base, "proj");
  mkdirSync(join(cwd, ".git"), { recursive: true });
  priorConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
});
after(() => {
  if (priorConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = priorConfigDir;
  rmSync(base, { recursive: true, force: true });
});

const writeJson = (dir, config) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify(config));
};
const writeGlobal = (config) => writeJson(join(base, "cfg", "torch"), config);
const writeProject = (config) => writeJson(join(cwd, ".torch"), config);
const writeEngramGlobal = (config) => writeJson(join(base, "cfg", "engram"), config);
const writeEngramProject = (config) => writeJson(join(cwd, ".engram"), config);
const clearConfigs = () => {
  rmSync(join(base, "cfg"), { recursive: true, force: true });
  rmSync(join(cwd, ".torch"), { recursive: true, force: true });
  rmSync(join(cwd, ".engram"), { recursive: true, force: true });
};

test("prepare merges per key: defaults, then global, then project", () => {
  clearConfigs();
  assert.deepEqual(prepareConfig(cwd), PREPARE_DEFAULTS);
  writeGlobal({ prepare: { max_torch_chars: 5000 } });
  assert.deepEqual(prepareConfig(cwd), { ...PREPARE_DEFAULTS, max_torch_chars: 5000 });
  writeProject({ prepare: { fit_check_headroom_chars: 800 } });
  assert.deepEqual(prepareConfig(cwd), { ...PREPARE_DEFAULTS, max_torch_chars: 5000, fit_check_headroom_chars: 800 });
  writeProject({ prepare: { max_torch_chars: 6000 } });
  assert.equal(prepareConfig(cwd).max_torch_chars, 6000);
});

test("a project prepare without max_torch_chars keeps the global cap for torch fit", () => {
  const e = env();
  mkdirSync(join(e.cfg, "torch"), { recursive: true });
  writeFileSync(join(e.cfg, "torch", "config.json"), JSON.stringify({ prepare: { max_torch_chars: 5000 } }));
  assert.match(tc(e, ["fit", "abcdefgh"]), /8\/5000 chars/);
  mkdirSync(join(e.proj, ".torch"), { recursive: true });
  writeFileSync(join(e.proj, ".torch", "config.json"), JSON.stringify({ prepare: { fit_check_headroom_chars: 800 } }));
  assert.match(tc(e, ["fit", "abcdefgh"]), /8\/5000 chars/);
  rmSync(e.base, { recursive: true, force: true });
});

test("an engram config file stands in for a prepare or tracker section the torch file lacks, per layer", () => {
  clearConfigs();
  writeEngramGlobal({ prepare: { max_torch_chars: 4100 }, tracker: { command: ["legacy-tracker"] } });
  assert.equal(prepareConfig(cwd).max_torch_chars, 4100);
  assert.deepEqual(trackerConfig(cwd).command, ["legacy-tracker"]);
  writeEngramProject({ prepare: { fit_check_headroom_chars: 700 } });
  assert.deepEqual(prepareConfig(cwd), { ...PREPARE_DEFAULTS, max_torch_chars: 4100, fit_check_headroom_chars: 700 });
  writeProject({ prepare: { max_torch_chars: 4200 } });
  assert.deepEqual(prepareConfig(cwd), { ...PREPARE_DEFAULTS, max_torch_chars: 4200 });
  writeGlobal({ prepare: { max_torch_chars: 4300 } });
  assert.equal(prepareConfig(cwd).max_torch_chars, 4200);
  writeProject({});
  assert.deepEqual(prepareConfig(cwd), { ...PREPARE_DEFAULTS, max_torch_chars: 4300, fit_check_headroom_chars: 700 });
});

test("the torch CLI reads the cap from an engram config file when no torch file has one", () => {
  const e = env();
  mkdirSync(join(e.cfg, "engram"), { recursive: true });
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ prepare: { max_torch_chars: 5000 } }));
  assert.deepEqual(JSON.parse(tc(e, ["config", "prepare", "--json"])), { ...PREPARE_DEFAULTS, max_torch_chars: 5000 });
  rmSync(e.base, { recursive: true, force: true });
});

test("prepare defaults are deep-frozen and a returned section is the caller's own copy", () => {
  clearConfigs();
  const before = structuredClone(PREPARE_DEFAULTS);
  assert.throws(() => { PREPARE_DEFAULTS.max_torch_chars = "mutated"; }, TypeError);
  assert.throws(() => { PREPARE_DEFAULTS.added = true; }, TypeError);
  const section = prepareConfig(cwd);
  section.max_torch_chars = "caller change";
  assert.deepEqual(PREPARE_DEFAULTS, before);
  assert.deepEqual(prepareConfig(cwd), before);
});

test("with no config file the tracker section has no command", () => {
  clearConfigs();
  assert.deepEqual(trackerConfig(cwd), {});
});

const MERGED_OWNERS = [
  { key: "prepare", accessor: prepareConfig, defaults: PREPARE_DEFAULTS },
  { key: "tracker", accessor: trackerConfig, defaults: {} },
  { key: "stash", accessor: stashConfig, defaults: {} },
];

const sectionHas = (section, expected) => {
  for (const [name, value] of Object.entries(expected)) assert.deepEqual(section[name], value, name);
};

for (const { key, accessor, defaults } of MERGED_OWNERS) {
  test(`${key} owner: defaults with no config files, then global, then project, key by key`, () => {
    clearConfigs();
    sectionHas(accessor(cwd), defaults);

    writeGlobal({ [key]: { probe_a: "g", probe_b: "g" } });
    sectionHas(accessor(cwd), { ...defaults, probe_a: "g", probe_b: "g" });

    writeProject({ [key]: { probe_b: "p", probe_c: "p" } });
    sectionHas(accessor(cwd), { ...defaults, probe_a: "g", probe_b: "p", probe_c: "p" });

    const primitiveDefault = Object.keys(defaults).find((name) => typeof defaults[name] !== "object");
    if (primitiveDefault) {
      const globalValue = `${key}-global`;
      const projectValue = `${key}-project`;
      writeGlobal({ [key]: { [primitiveDefault]: globalValue } });
      writeProject({});
      assert.equal(accessor(cwd)[primitiveDefault], globalValue);
      writeProject({ [key]: { [primitiveDefault]: projectValue } });
      assert.equal(accessor(cwd)[primitiveDefault], projectValue);
    }
  });
}

test("the config owner table lists every configSection call in lib", () => {
  const libDir = new URL("../lib/", import.meta.url);
  const calls = readdirSync(libDir)
    .filter((file) => file.endsWith(".mjs") && file !== "paths.mjs")
    .reduce((total, file) => total + (readFileSync(new URL(file, libDir), "utf8").match(/configSection\(\{/g) ?? []).length, 0);
  assert.equal(MERGED_OWNERS.length, calls);
});

test("sections the memory rebuild retired are ignored: a config that still has them loads and leaves prepare alone", () => {
  clearConfigs();
  writeGlobal({ recap_after_hours: 8, cap: 500, audit: { add_gate: 0.9 }, prepare: { max_torch_chars: 4000 } });
  assert.equal(prepareConfig(cwd).max_torch_chars, 4000);
});

const globalConfigPath = () => join(base, "cfg", "torch", "config.json");
const FIXED_MTIME_SECONDS = 1_700_000_000;

test("an edit to a config file is seen on the next call, with no restart", () => {
  clearConfigs();
  writeGlobal({ prepare: { max_torch_chars: 5000 } });
  assert.equal(prepareConfig(cwd).max_torch_chars, 5000);
  writeGlobal({ prepare: { max_torch_chars: 6000, fit_check_headroom_chars: 1 } });
  assert.deepEqual(prepareConfig(cwd), { ...PREPARE_DEFAULTS, max_torch_chars: 6000, fit_check_headroom_chars: 1 });
  writeProject({ prepare: { max_torch_chars: 7000 } });
  assert.equal(prepareConfig(cwd).max_torch_chars, 7000);
});

test("a same-size edit is seen whether or not it preserves the mtime", () => {
  clearConfigs();
  writeGlobal({ prepare: { max_torch_chars: 5000 } });
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS, FIXED_MTIME_SECONDS);
  assert.equal(prepareConfig(cwd).max_torch_chars, 5000);
  writeGlobal({ prepare: { max_torch_chars: 6000 } });
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS, FIXED_MTIME_SECONDS);
  assert.equal(prepareConfig(cwd).max_torch_chars, 6000);
  writeGlobal({ prepare: { max_torch_chars: 7000 } });
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS + 10, FIXED_MTIME_SECONDS + 10);
  assert.equal(prepareConfig(cwd).max_torch_chars, 7000);
});

const countingParses = (fn) => {
  const parse = JSON.parse;
  let parses = 0;
  JSON.parse = (...args) => { parses++; return parse(...args); };
  try { fn(); } finally { JSON.parse = parse; }
  return parses;
};

test("an unchanged file with an old mtime is parsed once; one modified within the last seconds is parsed every call", () => {
  clearConfigs();
  writeGlobal({ prepare: { max_torch_chars: 5000 } });
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS, FIXED_MTIME_SECONDS);
  assert.equal(countingParses(() => { prepareConfig(cwd); prepareConfig(cwd); prepareConfig(cwd); }), 1);
  writeGlobal({ prepare: { max_torch_chars: 5001 } });
  assert.equal(countingParses(() => { prepareConfig(cwd); prepareConfig(cwd); prepareConfig(cwd); }), 3);
});

test("a file that could not be read once is read again after it becomes readable", () => {
  clearConfigs();
  writeGlobal({ prepare: { max_torch_chars: 5000 } });
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS, FIXED_MTIME_SECONDS);
  chmodSync(globalConfigPath(), 0o000);
  try {
    assert.deepEqual(prepareConfig(cwd), PREPARE_DEFAULTS);
  } finally {
    chmodSync(globalConfigPath(), 0o644);
  }
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS, FIXED_MTIME_SECONDS);
  assert.equal(prepareConfig(cwd).max_torch_chars, 5000);
});

test("a deleted config file falls back to defaults, and a file that reappears is read again", () => {
  clearConfigs();
  writeGlobal({ prepare: { max_torch_chars: 5000 } });
  writeProject({ prepare: { fit_check_headroom_chars: 800 } });
  assert.equal(prepareConfig(cwd).max_torch_chars, 5000);
  rmSync(globalConfigPath());
  assert.deepEqual(prepareConfig(cwd), { ...PREPARE_DEFAULTS, fit_check_headroom_chars: 800 });
  rmSync(join(cwd, ".torch", "config.json"));
  assert.deepEqual(prepareConfig(cwd), PREPARE_DEFAULTS);
  writeGlobal({ prepare: { max_torch_chars: 5000 } });
  assert.equal(prepareConfig(cwd).max_torch_chars, 5000);
});

test("a file that becomes unparseable falls back to defaults on the next call", () => {
  clearConfigs();
  writeGlobal({ prepare: { max_torch_chars: 5000 } });
  assert.equal(prepareConfig(cwd).max_torch_chars, 5000);
  writeFileSync(globalConfigPath(), "{ not json");
  assert.deepEqual(prepareConfig(cwd), PREPARE_DEFAULTS);
});

