// How each owner's config section layers project over global over defaults. Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, utimesSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { commandProviders, dashboardConfig, DASHBOARD_DEFAULTS } from "../lib/work-read.mjs";
import { autofireConfig, AUTOFIRE_DEFAULTS } from "../../chain/lib/autotorch.mjs";
import { chainConfig, CHAIN_DEFAULTS } from "../../chain/lib/chain-core.mjs";

let base, cwd, priorConfigDir;
before(() => {
  base = mkdtempSync(join(tmpdir(), "engram-layers-"));
  cwd = join(base, "proj");
  mkdirSync(join(cwd, ".git"), { recursive: true });
  priorConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
});
after(() => {
  if (priorConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = priorConfigDir;
  rmSync(base, { recursive: true, force: true });
});

const writeGlobal = (config) => {
  mkdirSync(join(base, "cfg", "engram"), { recursive: true });
  writeFileSync(join(base, "cfg", "engram", "config.json"), JSON.stringify(config));
};
const writeProject = (config) => {
  mkdirSync(join(cwd, ".engram"), { recursive: true });
  writeFileSync(join(cwd, ".engram", "config.json"), JSON.stringify(config));
};
const clearConfigs = () => {
  rmSync(join(base, "cfg"), { recursive: true, force: true });
  rmSync(join(cwd, ".engram"), { recursive: true, force: true });
};

test("a null chain torch_max_chars in the global or project config stays null instead of falling back to the default", () => {
  clearConfigs();
  assert.equal(chainConfig(cwd).torch_max_chars, CHAIN_DEFAULTS.torch_max_chars);
  writeGlobal({ chain: { torch_max_chars: null } });
  assert.equal(chainConfig(cwd).torch_max_chars, null);
  clearConfigs();
  writeProject({ chain: { torch_max_chars: null } });
  assert.equal(chainConfig(cwd).torch_max_chars, null);
  writeGlobal({ chain: { torch_max_chars: 5000 } });
  assert.equal(chainConfig(cwd).torch_max_chars, null);
});

test("a provider list from the project wins only when it is an array, even an empty one", () => {
  const globalList = [{ name: "g", command: ["g"] }];
  const projectList = [{ name: "p", command: ["p"] }];
  const names = () => commandProviders(cwd, "work").map((p) => p.name);
  clearConfigs();
  writeGlobal({ dashboard: { work: globalList } });
  assert.deepEqual(names(), ["g"]);
  writeProject({ dashboard: { work: projectList } });
  assert.deepEqual(names(), ["p"]);
  writeProject({ dashboard: { work: [] } });
  assert.deepEqual(names(), []);
  for (const notAnArray of [null, "x", { name: "p", command: ["p"] }]) {
    writeProject({ dashboard: { work: notAnArray } });
    assert.deepEqual(names(), ["g"], JSON.stringify(notAnArray));
  }
});

test("provider lists never come from defaults", () => {
  clearConfigs();
  for (const key of ["work", "findings", "health", "starters"]) assert.deepEqual(commandProviders(cwd, key), [], key);
});

test("dashboard.team merges per key: defaults, then global, then project, with hosts replaced whole", () => {
  clearConfigs();
  assert.deepEqual(dashboardConfig(cwd).team, DASHBOARD_DEFAULTS.team);
  writeGlobal({ dashboard: { team: { enabled: true, bind: "10.0.0.5", hosts: ["a"] }, idle_timeout_ms: 5 } });
  assert.deepEqual(dashboardConfig(cwd).team, { ...DASHBOARD_DEFAULTS.team, enabled: true, bind: "10.0.0.5", hosts: ["a"] });
  writeProject({ dashboard: { team: { port: 5000 } } });
  const section = dashboardConfig(cwd);
  assert.deepEqual(section.team, { enabled: true, bind: "10.0.0.5", port: 5000, hosts: ["a"] });
  assert.equal(section.idle_timeout_ms, 5);
  writeProject({ dashboard: { team: { bind: "10.0.0.9", hosts: ["b", "c"] } } });
  assert.deepEqual(dashboardConfig(cwd).team, { enabled: true, bind: "10.0.0.9", port: DASHBOARD_DEFAULTS.team.port, hosts: ["b", "c"] });
});

test("a project dashboard.team of null or false switches the team listener off over a global enabled block", () => {
  for (const off of [null, false]) {
    clearConfigs();
    writeGlobal({ dashboard: { team: { enabled: true, bind: "10.0.0.5", hosts: ["a"] } } });
    writeProject({ dashboard: { team: off } });
    assert.deepEqual(dashboardConfig(cwd).team, DASHBOARD_DEFAULTS.team, String(off));
  }
});

test("a null team key in a layer does not override the layer below it", () => {
  clearConfigs();
  writeGlobal({ dashboard: { team: { enabled: true, bind: "10.0.0.5", port: 5000 } } });
  writeProject({ dashboard: { team: { bind: null, port: null } } });
  assert.deepEqual(dashboardConfig(cwd).team, { enabled: true, bind: "10.0.0.5", port: 5000, hosts: [] });
  writeGlobal({ dashboard: { team: { enabled: true, bind: null, port: null } } });
  writeProject({ dashboard: { team: { bind: "10.0.0.9" } } });
  assert.deepEqual(dashboardConfig(cwd).team, { enabled: true, bind: "10.0.0.9", port: DASHBOARD_DEFAULTS.team.port, hosts: [] });
});

test("a project team block that omits enabled inherits a global enabled: true", () => {
  clearConfigs();
  writeGlobal({ dashboard: { team: { enabled: true, bind: "10.0.0.5" } } });
  writeProject({ dashboard: { team: { port: 5000 } } });
  assert.equal(dashboardConfig(cwd).team.enabled, true);
});

const FROZEN_DEFAULTS = [
  ["autofire", AUTOFIRE_DEFAULTS, autofireConfig],
  ["dashboard", DASHBOARD_DEFAULTS, dashboardConfig],
  ["chain", CHAIN_DEFAULTS, chainConfig],
];

for (const [name, defaults, accessor] of FROZEN_DEFAULTS) {
  test(`${name} defaults are deep-frozen and a returned section is the caller's own copy`, () => {
    clearConfigs();
    const firstKey = Object.keys(defaults)[0];
    const before = structuredClone(defaults);
    assert.throws(() => { defaults[firstKey] = "mutated"; }, TypeError);
    assert.throws(() => { defaults.added = true; }, TypeError);
    for (const value of Object.values(defaults)) {
      if (value === null || typeof value !== "object") continue;
      assert.ok(Object.isFrozen(value), "nested objects and arrays are frozen");
      if (Array.isArray(value)) assert.throws(() => value.push("x"), TypeError);
    }
    const baseline = accessor(cwd);
    const section = accessor(cwd);
    section[firstKey] = "caller change";
    for (const value of Object.values(section)) if (Array.isArray(value)) value.push("caller change");
    assert.deepEqual(defaults, before);
    assert.deepEqual(accessor(cwd), baseline);
  });
}

const MERGED_OWNERS = [
  { key: "autofire", accessor: autofireConfig, defaults: AUTOFIRE_DEFAULTS },
  { key: "dashboard", accessor: dashboardConfig, defaults: DASHBOARD_DEFAULTS },
  { key: "chain", accessor: chainConfig, defaults: CHAIN_DEFAULTS },
];

test("sections the memory rebuild retired are ignored: a config that still has them loads and leaves the live sections alone", () => {
  clearConfigs();
  const retired = { recap_after_hours: 8, cap: 500, div: 3.5, default_ttl: "30d", immune: { max_records: 3 }, audit: { add_gate: 0.9 }, capture: { remind: true }, sources: { native_floor: 1 } };
  writeGlobal({ ...retired, autofire: { max_chain: 4 } });
  writeProject({ ...retired, autofire: { user_name: "Dana" } });
  assert.equal(autofireConfig(cwd).max_chain, 4);
  assert.equal(autofireConfig(cwd).user_name, "Dana");
  assert.deepEqual(chainConfig(cwd), CHAIN_DEFAULTS);
});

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

test("the config owner tables list every configSection call in lib", () => {
  const countIn = (libDir, skip) => readdirSync(libDir)
    .filter((file) => file.endsWith(".mjs") && !skip.includes(file))
    .reduce((total, file) => total + (readFileSync(new URL(file, libDir), "utf8").match(/configSection\(\{/g) ?? []).length, 0);
  const calls = countIn(new URL("../lib/", import.meta.url), ["paths-config.mjs", "app-paths-config.mjs"])
    + countIn(new URL("../../chain/lib/", import.meta.url), ["paths.mjs"]);
  const readersWithoutAccessorExport = 1;
  assert.equal(MERGED_OWNERS.length + readersWithoutAccessorExport, calls);
});

const globalConfigPath = () => join(base, "cfg", "engram", "config.json");
const FIXED_MTIME_SECONDS = 1_700_000_000;

test("an edit to a config file is seen on the next call, with no restart", () => {
  clearConfigs();
  writeGlobal({ autofire: { max_chain: 5000 } });
  assert.equal(autofireConfig(cwd).max_chain, 5000);
  writeGlobal({ autofire: { max_chain: 6000, pause_cut_tokens: 1 } });
  assert.deepEqual(autofireConfig(cwd), { ...AUTOFIRE_DEFAULTS, max_chain: 6000, pause_cut_tokens: 1 });
  writeProject({ autofire: { max_chain: 7000 } });
  assert.equal(autofireConfig(cwd).max_chain, 7000);
});

test("a same-size edit is seen whether or not it preserves the mtime", () => {
  clearConfigs();
  writeGlobal({ autofire: { max_chain: 5000 } });
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS, FIXED_MTIME_SECONDS);
  assert.equal(autofireConfig(cwd).max_chain, 5000);
  writeGlobal({ autofire: { max_chain: 6000 } });
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS, FIXED_MTIME_SECONDS);
  assert.equal(autofireConfig(cwd).max_chain, 6000);
  writeGlobal({ autofire: { max_chain: 7000 } });
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS + 10, FIXED_MTIME_SECONDS + 10);
  assert.equal(autofireConfig(cwd).max_chain, 7000);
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
  writeGlobal({ autofire: { max_chain: 5000 } });
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS, FIXED_MTIME_SECONDS);
  assert.equal(countingParses(() => { autofireConfig(cwd); autofireConfig(cwd); autofireConfig(cwd); }), 1);
  writeGlobal({ autofire: { max_chain: 5001 } });
  assert.equal(countingParses(() => { autofireConfig(cwd); autofireConfig(cwd); autofireConfig(cwd); }), 3);
});

test("a file that could not be read once is read again after it becomes readable", () => {
  clearConfigs();
  writeGlobal({ autofire: { max_chain: 5000 } });
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS, FIXED_MTIME_SECONDS);
  chmodSync(globalConfigPath(), 0o000);
  try {
    assert.deepEqual(autofireConfig(cwd), AUTOFIRE_DEFAULTS);
  } finally {
    chmodSync(globalConfigPath(), 0o644);
  }
  utimesSync(globalConfigPath(), FIXED_MTIME_SECONDS, FIXED_MTIME_SECONDS);
  assert.equal(autofireConfig(cwd).max_chain, 5000);
});

test("a deleted config file falls back to defaults, and a file that reappears is read again", () => {
  clearConfigs();
  writeGlobal({ autofire: { max_chain: 5000 } });
  writeProject({ autofire: { pause_cut_tokens: 800 } });
  assert.equal(autofireConfig(cwd).max_chain, 5000);
  rmSync(globalConfigPath());
  assert.deepEqual(autofireConfig(cwd), { ...AUTOFIRE_DEFAULTS, pause_cut_tokens: 800 });
  rmSync(join(cwd, ".engram", "config.json"));
  assert.deepEqual(autofireConfig(cwd), AUTOFIRE_DEFAULTS);
  writeGlobal({ autofire: { max_chain: 5000 } });
  assert.equal(autofireConfig(cwd).max_chain, 5000);
});

test("a file that becomes unparseable falls back to defaults on the next call", () => {
  clearConfigs();
  writeGlobal({ autofire: { max_chain: 5000 } });
  assert.equal(autofireConfig(cwd).max_chain, 5000);
  writeFileSync(globalConfigPath(), "{ not json");
  assert.deepEqual(autofireConfig(cwd), AUTOFIRE_DEFAULTS);
});

test("mutating a returned section does not leak into the next call", () => {
  clearConfigs();
  writeGlobal({ dashboard: { work: [{ name: "g", command: ["g"] }], team: { hosts: ["a"] } }, autofire: { max_chain: 5000 }, cap: 500 });
  writeProject({ dashboard: { team: { port: 5000 } } });
  const first = dashboardConfig(cwd);
  first.work[0].name = "changed";
  first.work.push({ name: "extra", command: ["x"] });
  first.team.hosts.push("b");
  first.team.port = 1;
  first.idle_timeout_ms = 1;
  autofireConfig(cwd).max_chain = 1;
  const second = dashboardConfig(cwd);
  assert.deepEqual(second.work, [{ name: "g", command: ["g"] }]);
  assert.deepEqual(second.team, { ...DASHBOARD_DEFAULTS.team, hosts: ["a"], port: 5000 });
  assert.equal(second.idle_timeout_ms, DASHBOARD_DEFAULTS.idle_timeout_ms);
  assert.equal(autofireConfig(cwd).max_chain, 5000);
});
