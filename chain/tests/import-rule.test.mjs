import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const ENGRAM_ROOT = resolve(ROOT, "..", "engram");
const SELF = join(HERE, "import-rule.test.mjs");

const rootsOf = (engramRoot) => [engramRoot, ...(existsSync(engramRoot) ? [realpathSync(engramRoot)] : [])];
const isUnder = (path, engramRoot) => rootsOf(engramRoot).some((root) => path === root || path.startsWith(root + sep));

const linkTarget = (path) => {
  try { return realpathSync(path); } catch { return resolve(dirname(path), readlinkSync(path)); }
};

function scanTree(dir, engramRoot, seen = new Set()) {
  seen.add(realpathSync(dir));
  const files = [];
  const symlinksIntoEngram = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isSymbolicLink()) {
      const target = linkTarget(path);
      if (isUnder(target, engramRoot)) { symlinksIntoEngram.push(path); continue; }
      if (!existsSync(target)) continue;
      if (!statSync(target).isDirectory()) { files.push(path); continue; }
      if (seen.has(target)) continue;
      const inner = scanTree(path, engramRoot, seen);
      files.push(...inner.files);
      symlinksIntoEngram.push(...inner.symlinksIntoEngram);
    } else if (e.isDirectory()) {
      if (e.name === "node_modules" || seen.has(realpathSync(path))) continue;
      const inner = scanTree(path, engramRoot, seen);
      files.push(...inner.files);
      symlinksIntoEngram.push(...inner.symlinksIntoEngram);
    } else files.push(path);
  }
  return { files, symlinksIntoEngram };
}

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bcreateRequire\s*\([^)]*\)\s*\(\s*)["']([^"']+)["']/g;
const specifiersOf = (source) => [...source.matchAll(SPECIFIER)].map((m) => m[1]);

const resolveSpecifier = (spec, fromDir) => {
  if (spec.startsWith("file:")) {
    try { return fileURLToPath(spec); } catch { return null; }
  }
  if (spec.startsWith("/")) return resolve(spec);
  if (spec.startsWith(".")) return resolve(fromDir, spec);
  return null;
};

const importsEngram = (source, fromDir, engramRoot) => specifiersOf(source).filter((spec) => {
  const target = resolveSpecifier(spec, fromDir);
  return target !== null && isUnder(target, engramRoot);
});

const NAMES_ENGRAM_PATH = /\.\.\/engram(?![\w-])|["'`]engram\/|["']\.\.(?:\/\.\.)*["']\s*,\s*["']engram["']/;

const scan = () => scanTree(ROOT, ENGRAM_ROOT);
const chainFiles = () => scan().files.filter((file) => file !== SELF);

test("no file under chain imports anything from the engram plugin, statically or dynamically", () => {
  const offenders = [];
  for (const file of chainFiles()) {
    for (const spec of importsEngram(readFileSync(file, "utf8"), dirname(file), ENGRAM_ROOT)) offenders.push(`${relative(ROOT, file)} imports ${spec}`);
  }
  assert.deepEqual(offenders, []);
});

test("no file under chain reads the engram plugin by path", () => {
  const offenders = [];
  for (const file of chainFiles()) {
    if (NAMES_ENGRAM_PATH.test(readFileSync(file, "utf8"))) offenders.push(`${relative(ROOT, file)} names the engram plugin path`);
  }
  assert.deepEqual(offenders, []);
});

test("no symlink under chain lands in the engram plugin", () => {
  assert.deepEqual(scan().symlinksIntoEngram.map((path) => relative(ROOT, path)), []);
});

test("the guards flag every way to reach the engram plugin", () => {
  const dir = join("/plugins", "chain", "lib");
  const engram = "/plugins/engram";
  assert.equal(importsEngram(`import x from "../../engram/lib/a.mjs";`, dir, engram).length, 1);
  assert.equal(importsEngram(`const x = require("../../engram/lib/a.cjs");`, dir, engram).length, 1);
  assert.equal(importsEngram(`await import("/plugins/engram/lib/a.mjs");`, dir, engram).length, 1);
  assert.equal(importsEngram(`import x from "file:///plugins/engram/lib/a.mjs";`, dir, engram).length, 1);
  assert.equal(importsEngram(`import x from "../../torch/lib/a.mjs";`, dir, engram).length, 0);
  assert.equal(importsEngram(`import x from "node:fs";`, dir, engram).length, 0);
  assert.ok(NAMES_ENGRAM_PATH.test(`const p = join(HERE, "..", "..", "engram");`));
  assert.ok(NAMES_ENGRAM_PATH.test(`const p = "../engram/lib";`));
  assert.ok(NAMES_ENGRAM_PATH.test(`const p = join(root, "engram/lib");`));
});

test("ENGRAM_ROOT as a project-root variable is not an engram plugin path", () => {
  for (const source of [
    `env: { ENGRAM_ROOT: mkdtempSync(join(tmpdir(), "engram-chain-")) }`,
    `const ENGRAM_ROOT = process.env.ENGRAM_ROOT ?? join(homedir(), ".claude", "engram");`,
    `ENGRAM_ROOT="$(mktemp -d)/engram-project"`,
  ]) assert.equal(NAMES_ENGRAM_PATH.test(source), false, source);
});

test("symlinks into the engram plugin are found, dirs and files, and other symlinks are followed", () => {
  const base = mkdtempSync(join(tmpdir(), "chain-import-rule-"));
  try {
    const engram = join(base, "engram");
    const chain = join(base, "chain");
    mkdirSync(join(engram, "lib"), { recursive: true });
    mkdirSync(join(chain, "lib"), { recursive: true });
    mkdirSync(join(base, "elsewhere"));
    writeFileSync(join(engram, "lib", "a.mjs"), "");
    writeFileSync(join(base, "elsewhere", "b.mjs"), "");
    symlinkSync(join(engram, "lib"), join(chain, "lib", "dir-link"));
    symlinkSync(join(engram, "lib", "a.mjs"), join(chain, "lib", "file-link.mjs"));
    symlinkSync(join("..", "..", "engram", "lib"), join(chain, "lib", "relative-link"));
    symlinkSync(join(base, "elsewhere"), join(chain, "lib", "ok-link"));
    symlinkSync(join(chain, "lib"), join(chain, "lib", "cycle"));
    const { files, symlinksIntoEngram } = scanTree(chain, engram);
    assert.deepEqual(symlinksIntoEngram.map((p) => relative(chain, p)).sort(), ["lib/dir-link", "lib/file-link.mjs", "lib/relative-link"]);
    assert.ok(files.some((f) => f.endsWith(join("ok-link", "b.mjs"))));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
