import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CHAIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "chain");
const chain = (...args) => spawnSync(CHAIN, args, { encoding: "utf8" });

for (const flag of ["help", "--help", "-h"]) {
  test(`chain ${flag} prints usage and exits 0`, () => {
    const r = chain(flag);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^usage: chain <command>/);
    assert.match(r.stdout, /^ {2}help /m);
  });
}

test("chain with an unknown command names it, prints usage to stderr and exits non-zero", () => {
  const r = chain("frobnicate");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /unknown command frobnicate/);
  assert.match(r.stderr, /usage: chain <command>/);
  assert.equal(r.stdout, "");
});

test("chain with no command prints usage to stderr and exits non-zero", () => {
  const r = chain();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /usage: chain <command>/);
});

for (const command of ["autotorch-state", "autotorch-root", "config"]) {
  for (const flag of ["--help", "-h"]) {
    test(`chain ${command} ${flag} prints that command's usage and exits 0`, () => {
      const r = chain(command, flag);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, new RegExp(`^ {2}chain ${command} `));
    });
  }

  test(`chain ${command} rejects a flag other than --json and names it`, () => {
    const r = chain(command, "--json", "--bogus");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unknown flag --bogus/);
    assert.equal(r.stdout, "");
  });
}

test("with CHAIN_PROG set, the chain CLI takes the whole argv as an engram chain call and speaks under that name", () => {
  const embedded = (...args) => spawnSync(CHAIN, args, { encoding: "utf8", env: { ...process.env, CHAIN_PROG: "engram chain" } });
  const bare = embedded();
  assert.equal(bare.status, 1);
  assert.equal(bare.stderr.trim(), "engram chain new|start|status|stop|answer|close|migrate — see engram chain --help");
  const unknown = embedded("frobnicate");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /^engram chain new\|start/);
  const badFlag = embedded("status", "--bogus");
  assert.equal(badFlag.status, 1);
  assert.equal(badFlag.stderr.trim(), "engram chain status: unknown flag --bogus");
  const flagFirst = embedded("--json", "status", "no-such-run");
  assert.equal(flagFirst.status, 1);
  assert.match(flagFirst.stderr, /^engram chain: no chain run "no-such-run"/);
});

test("CHAIN_PROG is read once and removed, so nothing the chain CLI starts inherits it", () => {
  const dir = mkdtempSync(join(tmpdir(), "chain-prog-"));
  try {
    const preload = join(dir, "report-env.mjs");
    const report = join(dir, "report");
    writeFileSync(preload, `import { writeFileSync } from "node:fs";\nprocess.on("exit", () => writeFileSync(${JSON.stringify(report)}, String(process.env.CHAIN_PROG)));\n`);
    const r = spawnSync(CHAIN, ["status", "no-such-run"], {
      encoding: "utf8",
      env: { ...process.env, CHAIN_PROG: "engram chain", NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` },
    });
    assert.match(r.stderr, /^engram chain: no chain run/);
    assert.equal(readFileSync(report, "utf8"), "undefined");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
