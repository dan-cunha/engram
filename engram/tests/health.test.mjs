// Host health grading and the dashboard's /api/health report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { gradeDisk, gradeMemory, gradeLoad, worst, healthReport, nodeCheck } from "../lib/health.mjs";

const GB = 1024 ** 3;

test("grades step ok → warn → bad at the thresholds", () => {
  assert.equal(gradeDisk(100 * GB, 40), "ok");
  assert.equal(gradeDisk(50 * GB, 40), "warn");
  assert.equal(gradeDisk(39 * GB, 40), "bad");
  assert.equal(gradeMemory(35), "ok");
  assert.equal(gradeMemory(15), "warn");
  assert.equal(gradeMemory(5), "bad");
  assert.equal(gradeLoad(0.7), "ok");
  assert.equal(gradeLoad(1.5), "warn");
  assert.equal(gradeLoad(2.5), "bad");
});

test("the report's level is its worst check", () => {
  assert.equal(worst([{ level: "ok" }, { level: "unknown" }]), "unknown");
  assert.equal(worst([{ level: "warn" }, { level: "bad" }, { level: "ok" }]), "bad");
  assert.equal(worst([]), "ok");
});

test("the disk check uses the project's free_disk_floor_gb", async () => {
  const base = mkdtempSync(join(tmpdir(), "engram-health-"));
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  mkdirSync(join(base, ".git"));
  mkdirSync(join(base, ".engram"));
  writeFileSync(join(base, ".engram", "config.json"), JSON.stringify({ chain: { free_disk_floor_gb: 1e9 } }));
  const r = await healthReport(base);
  const disks = r.checks.filter((c) => c.label === "Disk");
  assert.ok(disks.length >= 1);
  assert.ok(disks.every((c) => c.level === "bad"));
  assert.equal(r.level, "bad");
  for (const k of ["auth", "api", "node", "memory", "cpu", "claude"]) assert.ok(r.checks.some((c) => c.key === k), k);
  assert.equal(r.checks.some((c) => c.key === "exclusive"), false);
  assert.ok(r.checks.every((c) => typeof c.group === "string" && c.group));
  assert.equal(r.checks.find((c) => c.key === "memory").group, "Machine");
  assert.equal(r.checks.find((c) => c.key === "auth").group, "Claude");
  delete process.env.CLAUDE_CONFIG_DIR;
  rmSync(base, { recursive: true, force: true });
});

test("the exclusive-process check appears only when chain.exclusive_processes is set, read from the global config", async () => {
  const base = mkdtempSync(join(tmpdir(), "engram-health-"));
  process.env.CLAUDE_CONFIG_DIR = join(base, "cfg");
  mkdirSync(join(base, ".git"));
  mkdirSync(join(base, "cfg", "engram"), { recursive: true });
  writeFileSync(join(base, "cfg", "engram", "config.json"), JSON.stringify({ chain: { exclusive_processes: ["engram-test-no-such-process"] } }));
  const r = await healthReport(base);
  const c = r.checks.find((x) => x.key === "exclusive");
  assert.equal(c.level, "ok");
  assert.equal(c.value, "none");
  delete process.env.CLAUDE_CONFIG_DIR;
  rmSync(base, { recursive: true, force: true });
});

test("nodeCheck grades the running node against engines.node", () => {
  assert.equal(nodeCheck("22.1.0", 22).level, "ok");
  assert.equal(nodeCheck("24.0.0", 22).level, "ok");
  const old = nodeCheck("20.11.0", 22);
  assert.equal(old.level, "bad");
  assert.match(old.detail, /node >= 22/);
  assert.equal(nodeCheck("20.11.0", null), null);
  assert.equal(nodeCheck().level, "ok");
});

test("providerChecks keeps well-formed checks and namespaces their keys", async () => {
  const { providerChecks } = await import("../lib/health.mjs");
  assert.equal(providerChecks("jw", "not json"), null);
  assert.equal(providerChecks("jw", "{}"), null);
  const grouped = providerChecks("jw", JSON.stringify({ checks: [{ label: "A", value: "x", level: "ok", group: "Poller" }] }));
  assert.equal(grouped[0].group, "Poller");
  const out = providerChecks("jw", JSON.stringify({ checks: [
    { key: "pause", label: "Poller", value: "paused", level: "warn", detail: "d", tag: "Paused" },
    { label: "Bad", value: "x", level: "fine" },
    { label: "Agent", value: "loaded", level: "ok" },
  ] }));
  assert.deepEqual(out, [
    { key: "jw:pause", group: "jw", label: "Poller", value: "paused", level: "warn", detail: "d", tag: "Paused" },
    { key: "jw:1", group: "jw", label: "Agent", value: "loaded", level: "ok", detail: "" },
  ]);
});

test("dashboard.health commands add checks, and a failing one reports unknown", async () => {
  const base = mkdtempSync(join(tmpdir(), "engram-health-"));
  mkdirSync(join(base, ".git"));
  mkdirSync(join(base, ".engram"));
  const ok = JSON.stringify({ checks: [{ key: "pause", label: "Poller", value: "paused", level: "warn" }] });
  writeFileSync(join(base, ".engram", "config.json"), JSON.stringify({ dashboard: { health: [
    { name: "jw", command: ["node", "-e", `console.log(${JSON.stringify(ok)})`] },
    { name: "broken", command: ["node", "-e", "process.exit(3)"] },
  ] } }));
  const r = await healthReport(base);
  const jw = r.checks.find((c) => c.key === "jw:pause");
  assert.equal(jw.level, "warn");
  assert.equal(jw.group, "jw");
  const broken = r.checks.find((c) => c.key === "broken:provider");
  assert.equal(broken.level, "unknown");
  assert.equal(broken.group, "broken");
  assert.match(broken.detail, /failed \(3\)/);
  rmSync(base, { recursive: true, force: true });
});
