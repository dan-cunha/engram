import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const FORBIDDEN_PLUGINS = ["engram", "dashboard"];
const FORBIDDEN_ROOTS = FORBIDDEN_PLUGINS.map((name) => resolve(ROOT, "..", name));
const SELF = join(HERE, "import-rule.test.mjs");

const filesUnder = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const path = join(dir, e.name);
  if (e.isDirectory()) return e.name === "node_modules" ? [] : filesUnder(path);
  return [path];
});

const torchFiles = () => ["lib", "bin", "hooks", "skills", "tests"].flatMap((name) => filesUnder(join(ROOT, name))).filter((file) => file !== SELF);

const specifiersOf = (source) => [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bcreateRequire\s*\([^)]*\)\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1]);

const namesPluginPath = (name) => new RegExp(`\\.\\./${name}(?![\\w-])|["']\\.\\.(?:\\/\\.\\.)*["']\\s*,\\s*["']${name}["']`);
const POINTS_ENGRAM_ROOT_AT_ENGRAM = /ENGRAM_ROOT\b["']?\s*[:=][^\n]*engram/i;

test("no file under torch imports anything from the engram or dashboard plugin, statically or dynamically", () => {
  const offenders = [];
  for (const file of torchFiles()) {
    for (const spec of specifiersOf(readFileSync(file, "utf8"))) {
      if (!spec.startsWith(".")) continue;
      const target = resolve(dirname(file), spec);
      if (FORBIDDEN_ROOTS.some((root) => target === root || target.startsWith(root + sep))) offenders.push(`${relative(ROOT, file)} imports ${spec}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("no file under torch reads the engram or dashboard plugin by path or points ENGRAM_ROOT at engram", () => {
  const offenders = [];
  for (const file of torchFiles()) {
    const source = readFileSync(file, "utf8");
    for (const name of FORBIDDEN_PLUGINS) {
      if (namesPluginPath(name).test(source)) offenders.push(`${relative(ROOT, file)} names the ${name} plugin path`);
    }
    if (POINTS_ENGRAM_ROOT_AT_ENGRAM.test(source)) offenders.push(`${relative(ROOT, file)} points ENGRAM_ROOT at engram`);
  }
  assert.deepEqual(offenders, []);
});

test("the path guard flags both forbidden plugins and ignores lookalikes", () => {
  for (const name of FORBIDDEN_PLUGINS) {
    assert.ok(namesPluginPath(name).test(`const p = "../${name}/lib";`));
    assert.ok(namesPluginPath(name).test(`join(HERE, "..", "..", "${name}")`));
    assert.equal(namesPluginPath(name).test(`"../${name}-forward.mjs"`), false);
  }
});
