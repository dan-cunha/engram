// A provider's declared vocabulary is held across a failed poll and cleared by a later poll that declares none. Run: node --test tests/
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cachedWork, cachedFindings } from "../lib/work-read.mjs";

const base = mkdtempSync(join(tmpdir(), "engram-held-"));
const savedEnv = process.env.CLAUDE_CONFIG_DIR;
after(() => {
  if (savedEnv === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedEnv;
  rmSync(base, { recursive: true, force: true });
});

test("a failed poll keeps the provider's last declared vocabulary; a later poll without one clears it", async () => {
  const cfg = join(base, "cfg"), proj = join(base, "proj"), mode = join(base, "mode");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = cfg;
  const script = (name) => {
    const path = join(base, `${name}.mjs`);
    writeFileSync(path, `import { readFileSync } from "node:fs";
const m = readFileSync(${JSON.stringify(mode)}, "utf8").trim();
if (m === "fail") { process.stderr.write("boom"); process.exit(1); }
process.stdout.write(JSON.stringify({ items: [], ...(m === "declare" ? { vocabulary: { issueNoun: "Issue" } } : {}) }));
`);
    return path;
  };
  writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "A", command: [process.execPath, script("a")] }, { name: "B", command: [process.execPath, script("b")] }] } }));
  const work = cachedWork(proj, 0);
  const poll = async (m) => { writeFileSync(mode, m); return (await work.renew()).providers; };

  const declared = await poll("declare");
  assert.deepEqual(declared.map((p) => p.vocabulary), [{ issueNoun: "Issue" }, { issueNoun: "Issue" }]);

  const failed = await poll("fail");
  assert.ok(failed.every((p) => p.error));
  assert.deepEqual(failed.map((p) => p.vocabulary), [{ issueNoun: "Issue" }, { issueNoun: "Issue" }]);

  const cleared = await poll("quiet");
  assert.ok(cleared.every((p) => !p.error && !("vocabulary" in p)));

  const failedAgain = await poll("fail");
  assert.ok(failedAgain.every((p) => p.error && !("vocabulary" in p)));
});

test("a findings provider keeps its last declared vocabulary through a failed refresh; a later refresh without one clears it", async () => {
  const cfg = join(base, "fcfg"), proj = join(base, "fproj"), mode = join(base, "fmode");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = cfg;
  const script = join(base, "findings.mjs");
  writeFileSync(script, `import { readFileSync } from "node:fs";
const m = readFileSync(${JSON.stringify(mode)}, "utf8").trim();
if (m === "fail") { process.stderr.write("boom"); process.exit(1); }
process.stdout.write(JSON.stringify({ total: {}, weeks: [], ...(m === "declare" ? { vocabulary: { reviewHost: "Gitea" } } : {}) }));
`);
  writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ dashboard: { findings: [{ name: "F", command: [process.execPath, script] }] } }));
  const findings = cachedFindings(proj);
  const poll = async (m) => { writeFileSync(mode, m); await findings.refresh(); return findings().providers[0]; };

  assert.deepEqual((await poll("declare")).vocabulary, { reviewHost: "Gitea" });
  const failed = await poll("fail");
  assert.ok(failed.error);
  assert.deepEqual(failed.vocabulary, { reviewHost: "Gitea" });
  const cleared = await poll("quiet");
  assert.ok(!cleared.error && !("vocabulary" in cleared));
  const failedAgain = await poll("fail");
  assert.ok(failedAgain.error && !("vocabulary" in failedAgain));
});
