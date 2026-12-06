import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname, resolve, relative, sep } from "node:path";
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

const SIBLING_PLUGINS = ["torch"];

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
