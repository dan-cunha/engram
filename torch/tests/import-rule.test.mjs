import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const ENGRAM_ROOT = resolve(ROOT, "..", "engram");
const SELF = join(HERE, "import-rule.test.mjs");

const filesUnder = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const path = join(dir, e.name);
  if (e.isDirectory()) return e.name === "node_modules" ? [] : filesUnder(path);
  return [path];
});

const torchFiles = () => ["lib", "bin", "hooks", "skills", "tests"].flatMap((name) => filesUnder(join(ROOT, name))).filter((file) => file !== SELF);

const specifiersOf = (source) => [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bcreateRequire\s*\([^)]*\)\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1]);

const NAMES_ENGRAM_PATH = /\.\.\/engram(?![\w-])|["']\.\.(?:\/\.\.)*["']\s*,\s*["']engram["']/;
const POINTS_ENGRAM_ROOT_AT_ENGRAM = /ENGRAM_ROOT\b["']?\s*[:=][^\n]*engram/i;

test("no file under torch imports anything from the engram plugin, statically or dynamically", () => {
  const offenders = [];
  for (const file of torchFiles()) {
    for (const spec of specifiersOf(readFileSync(file, "utf8"))) {
      if (!spec.startsWith(".")) continue;
      const target = resolve(dirname(file), spec);
      if (target === ENGRAM_ROOT || target.startsWith(ENGRAM_ROOT + sep)) offenders.push(`${relative(ROOT, file)} imports ${spec}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("no file under torch reads the engram plugin by path or points ENGRAM_ROOT at it", () => {
  const offenders = [];
  for (const file of torchFiles()) {
    const source = readFileSync(file, "utf8");
    if (NAMES_ENGRAM_PATH.test(source)) offenders.push(`${relative(ROOT, file)} names the engram plugin path`);
    if (POINTS_ENGRAM_ROOT_AT_ENGRAM.test(source)) offenders.push(`${relative(ROOT, file)} points ENGRAM_ROOT at engram`);
  }
  assert.deepEqual(offenders, []);
});
