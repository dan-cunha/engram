import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve, relative, basename, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LIB = join(ROOT, "lib");
const FORBIDDEN_DIRS = [join(ROOT, "hooks"), join(ROOT, "loader")];

const sourceFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const path = join(dir, e.name);
  if (e.isDirectory()) return sourceFiles(path);
  return /\.(mjs|js)$/.test(e.name) ? [path] : [];
});

const specifiersOf = (source) => [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bcreateRequire\s*\([^)]*\)\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1]);

test("lib imports nothing from hooks or loader", () => {
  const offenders = [];
  for (const file of sourceFiles(LIB)) {
    for (const spec of specifiersOf(readFileSync(file, "utf8"))) {
      if (!spec.startsWith(".")) continue;
      const target = resolve(dirname(file), spec);
      if (FORBIDDEN_DIRS.some((d) => target === d || target.startsWith(d + sep))) offenders.push(`${relative(ROOT, file)} imports ${spec}`);
    }
  }
  assert.deepEqual(offenders, []);
});

const filesUnder = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const path = join(dir, e.name);
  return e.isDirectory() ? filesUnder(path) : [path];
});

const RUNTIME_DIRS = ["loader", "adapters", "tools", "install", "lib", "bin", "hooks", "skills"];

const SIBLING_PLUGINS = ["torch", "chain"];

for (const plugin of SIBLING_PLUGINS) {
  const pluginRoot = resolve(ROOT, "..", plugin);
  const forwardFile = join(LIB, `${plugin}-forward.mjs`);
  const pathText = new RegExp(`\\.\\./${plugin}(?![\\w-])|["']\\.\\.["']\\s*,\\s*["']${plugin}["']`);
  const boundaryFiles = () => RUNTIME_DIRS.filter((name) => existsSync(join(ROOT, name))).flatMap((name) => filesUnder(join(ROOT, name))).filter((file) => file !== forwardFile);

  test(`no engram runtime file imports from the ${plugin} plugin; ${plugin}-forward.mjs is the only file that names its path`, () => {
    const offenders = [];
    for (const file of boundaryFiles()) {
      const source = readFileSync(file, "utf8");
      for (const spec of specifiersOf(source)) {
        if (!spec.startsWith(".")) continue;
        const target = resolve(dirname(file), spec);
        if (target === pluginRoot || target.startsWith(pluginRoot + sep)) offenders.push(`${relative(ROOT, file)} imports ${spec}`);
      }
      if (pathText.test(source)) offenders.push(`${relative(ROOT, file)} names the ${plugin} plugin path`);
    }
    assert.deepEqual(offenders, []);
  });

  test(`${plugin}-forward.mjs is where engram reaches the ${plugin} plugin`, () => {
    assert.match(readFileSync(forwardFile, "utf8"), new RegExp(`"\\.\\.", "${plugin}"`));
  });

  test(`the ${plugin} boundary scan sees import, dynamic import and require forms of the plugin path`, () => {
    for (const source of [
      `import { a } from "../../${plugin}/lib/a.mjs";`,
      `const a = await import("../../${plugin}/lib/a.mjs");`,
      `const a = require("../../${plugin}/lib/a.cjs");`,
      `const a = createRequire(import.meta.url)("../../${plugin}/lib/a.cjs");`,
    ]) {
      const hits = specifiersOf(source).filter((spec) => resolve(ROOT, "lib", spec).startsWith(pluginRoot + sep));
      assert.equal(hits.length, 1, source);
    }
    assert.ok(pathText.test(`join(pluginRoot, "..", "${plugin}", "lib")`));
    assert.ok(pathText.test(`"../${plugin}/lib"`));
    assert.equal(pathText.test(`"../${plugin}-forward.mjs"`), false);
  });
}

const APP_RUN_MODULES = ["server", "work-read", "ask", "health"];

test("app modules learn where auto-torch runs live from the engram CLI, never from autotorch-layout", () => {
  const offenders = APP_RUN_MODULES.filter((name) => specifiersOf(readFileSync(join(LIB, `${name}.mjs`), "utf8")).some((spec) => /(^|\/)autotorch-layout\.mjs$/.test(spec)));
  assert.deepEqual(offenders, []);
});

const APP_ONLY_MODULES = ["work-read", "health", "app-store-dirs", "peer", "server", "work", "team-actions"];
const APP_CONFIG_KEYS = ["chain", "dashboard"];

test("app-only modules take config paths from app-paths-config, never paths-config", () => {
  const offenders = APP_ONLY_MODULES.filter((name) => specifiersOf(readFileSync(join(LIB, `${name}.mjs`), "utf8")).some((spec) => /(^|\/)paths-config\.mjs$/.test(spec)));
  assert.deepEqual(offenders, []);
});

const importsOf = (file) => specifiersOf(readFileSync(file, "utf8")).filter((spec) => spec.startsWith(".")).map((spec) => resolve(dirname(file), spec)).filter(existsSync);

const PATHS_CONFIG = join(LIB, "paths-config.mjs");

function routesToPathsConfig(entry) {
  const routes = [];
  const seen = new Set([entry]);
  const queue = [[entry]];
  while (queue.length) {
    const route = queue.shift();
    const from = route.at(-1);
    for (const to of importsOf(from)) {
      if (to === PATHS_CONFIG) routes.push([...route, to]);
      else if (!seen.has(to)) { seen.add(to); queue.push([...route, to]); }
    }
  }
  return routes;
}

test("no app module reaches paths-config.mjs through its imports", () => {
  const modules = [...new Set([...APP_RUN_MODULES, ...APP_ONLY_MODULES])];
  const offenders = modules.flatMap((name) => routesToPathsConfig(join(LIB, `${name}.mjs`)).map((route) => route.map((f) => basename(f)).join(" -> ")));
  assert.deepEqual(offenders, []);
});

const configSectionKeys = (source) => {
  const keys = [];
  for (const call of source.matchAll(/configSection\(\s*\{/g)) {
    const start = call.index + call[0].length - 1;
    let depth = 0;
    for (let i = start; i < source.length; i++) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}" && --depth === 0) break;
      else if (depth === 1) {
        const match = /^\bkey:\s*["']([^"']+)["']/.exec(source.slice(i));
        if (match && !/\w/.test(source[i - 1])) keys.push(match[1]);
      }
    }
  }
  return keys;
};

test("app configSection calls read only the chain and dashboard keys", () => {
  const modules = [...new Set([...APP_RUN_MODULES, ...APP_ONLY_MODULES])];
  const offenders = [];
  for (const name of modules) {
    for (const key of configSectionKeys(readFileSync(join(LIB, `${name}.mjs`), "utf8"))) {
      if (!APP_CONFIG_KEYS.includes(key)) offenders.push(`${name}.mjs reads ${key}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the config key scan finds a key wherever it sits in the call", () => {
  assert.deepEqual(configSectionKeys('configSection({ defaults: { key: "inner" }, key: "prepare" })'), ["prepare"]);
  assert.deepEqual(configSectionKeys('configSection({\n  defaults: X,\n  layer: Y,\n  key: "chain",\n})'), ["chain"]);
});

test("app-paths-config exports none of the store-folder helpers", async () => {
  const exported = Object.keys(await import("../lib/app-paths-config.mjs")).sort();
  assert.deepEqual(exported, ["configDir", "configSection", "deepFreeze", "findProjectRoot", "mergeKeys"]);
});

test("app-paths-config and paths-config resolve the same config files and values", async () => {
  const plugin = await import("../lib/paths-config.mjs");
  const app = await import("../lib/app-paths-config.mjs");
  const base = mkdtempSync(join(tmpdir(), "engram-paths-parity-"));
  const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, ENGRAM_ROOT: process.env.ENGRAM_ROOT };
  const writeConfig = (dir, config) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), JSON.stringify(config));
  };
  const defaults = { fromDefaults: true, shared: "default" };
  try {
    process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
    delete process.env.ENGRAM_ROOT;
    writeConfig(join(base, "cfg", "engram"), { probe: { shared: "global", onlyGlobal: 1 } });

    const plain = join(base, "plain");
    mkdirSync(join(plain, ".git"), { recursive: true });
    writeConfig(join(plain, ".engram"), { probe: { shared: "plain-project" } });

    const mainRepo = join(base, "main");
    const gitdir = join(mainRepo, ".git", "worktrees", "wt");
    mkdirSync(gitdir, { recursive: true });
    writeFileSync(join(gitdir, "commondir"), "../..\n");
    writeConfig(join(mainRepo, ".engram"), { probe: { shared: "main-project" } });
    const worktree = join(base, "wt");
    mkdirSync(join(worktree, "sub"), { recursive: true });
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitdir}\n`);

    const bare = join(base, "bare");
    mkdirSync(bare, { recursive: true });

    const resolveBoth = (cwd) => ({
      plugin: plugin.configSection({ key: "probe", defaults })(cwd),
      app: app.configSection({ key: "probe", defaults })(cwd),
    });
    for (const cwd of [plain, join(worktree, "sub"), bare]) {
      const { plugin: pluginValue, app: appValue } = resolveBoth(cwd);
      assert.deepEqual(appValue, pluginValue, cwd);
      assert.equal(app.findProjectRoot(cwd), plugin.findProjectRoot(cwd), cwd);
    }
    assert.equal(resolveBoth(join(worktree, "sub")).app.shared, "main-project");
    assert.equal(resolveBoth(plain).app.shared, "plain-project");
    assert.equal(resolveBoth(bare).app.shared, "global");
    assert.equal(app.configDir(), plugin.configDir());

    const layerSeen = (module, cwd) => {
      let received;
      const result = module.configSection({ key: "probe", defaults, layer: (d, g, p, files) => { received = { d, g, p, files }; return { d, g, p }; } })(cwd);
      return { result, received };
    };
    for (const cwd of [plain, join(worktree, "sub"), bare]) {
      const fromPlugin = layerSeen(plugin, cwd);
      const fromApp = layerSeen(app, cwd);
      assert.deepEqual(fromApp, fromPlugin, cwd);
      assert.deepEqual(Object.keys(fromApp.received.files), ["global", "project"]);
    }

    const brokenCases = {
      "a JSON syntax error": "{ not json",
      "an array at top level": "[1, 2]",
      "a number at top level": "42",
      "null at top level": "null",
    };
    const brokenRepo = join(base, "broken");
    mkdirSync(join(brokenRepo, ".git"), { recursive: true });
    mkdirSync(join(brokenRepo, ".engram"), { recursive: true });
    for (const [label, text] of Object.entries(brokenCases)) {
      writeFileSync(join(brokenRepo, ".engram", "config.json"), text);
      const { plugin: pluginBroken, app: appBroken } = resolveBoth(brokenRepo);
      assert.deepEqual(appBroken, pluginBroken, label);
      assert.equal(appBroken.shared, "global", label);
      writeFileSync(join(base, "cfg", "engram", "config.json"), text);
      const both = resolveBoth(brokenRepo);
      assert.deepEqual(both.app, both.plugin, label);
      assert.deepEqual(both.app, defaults, label);
      writeConfig(join(base, "cfg", "engram"), { probe: { shared: "global", onlyGlobal: 1 } });
    }

    const rooted = join(base, "rooted");
    writeConfig(join(rooted, ".engram"), { probe: { shared: "env-root" } });
    process.env.ENGRAM_ROOT = rooted;
    const { plugin: pluginRooted, app: appRooted } = resolveBoth(plain);
    assert.deepEqual(appRooted, pluginRooted);
    assert.equal(appRooted.shared, "env-root");
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(base, { recursive: true, force: true });
  }
});
