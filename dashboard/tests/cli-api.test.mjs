// dashboard api — authenticated GET against a running dashboard. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { BIN, env, eng, engCode } from "./cli-helpers.mjs";

async function startDashboard(e) {
  const child = spawn(BIN, ["dashboard", "--no-open", "--always-on", "--port", "0"], {
    cwd: e.proj, env: { ...process.env, HOME: e.base, CLAUDE_CONFIG_DIR: e.cfg, ENGRAM_DASHBOARD_ON: "" },
  });
  const port = await new Promise((res, rej) => {
    let out = "";
    const t = setTimeout(() => { child.kill(); rej(new Error("dashboard never printed a URL")); }, 10000);
    t.unref?.();
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) { clearTimeout(t); res(m[1]); }
    });
  });
  return { child, port };
}

test("api prints the body of an authenticated GET", async () => {
  const e = env();
  const { child, port } = await startDashboard(e);
  try {
    const r = engCode(e, ["api", "/api/ping", "--port", port]);
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.out), { ok: true });
  } finally {
    child.kill();
    rmSync(e.base, { recursive: true, force: true });
  }
});

test("api reports a rejected token and a missing route on stderr with a nonzero exit", async () => {
  const e = env();
  const { child, port } = await startDashboard(e);
  try {
    const missing = engCode(e, ["api", "/api/nope", "--port", port]);
    assert.notEqual(missing.code, 0);
    assert.match(missing.out, /dashboard api: 404 \/api\/nope/);

    writeFileSync(join(e.cfg, "engram-dashboard.token"), `${"0".repeat(32)}\n`);
    const forged = engCode(e, ["api", "/api/ping", "--port", port]);
    assert.notEqual(forged.code, 0);
    assert.match(forged.out, /dashboard api: 403 \/api\/ping/);
    assert.match(forged.out, /always-on dashboard/);
  } finally {
    child.kill();
    rmSync(e.base, { recursive: true, force: true });
  }
});

test("api names the missing token file", () => {
  const e = env();
  mkdirSync(e.cfg, { recursive: true });
  const r = engCode(e, ["api", "/api/ping", "--port", "1"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /dashboard api: no token at .*engram-dashboard\.token/);
  assert.match(r.out, /always-on dashboard/);
  rmSync(e.base, { recursive: true, force: true });
});

test("api says so when no dashboard is listening", () => {
  const e = env();
  mkdirSync(e.cfg, { recursive: true });
  writeFileSync(join(e.cfg, "engram-dashboard.token"), `${"a".repeat(32)}\n`);
  const r = engCode(e, ["api", "/api/ping", "--port", "1"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /dashboard api: no dashboard on 127\.0\.0\.1:1/);
  rmSync(e.base, { recursive: true, force: true });
});

test("api rejects a bare --port", () => {
  const e = env();
  mkdirSync(e.cfg, { recursive: true });
  writeFileSync(join(e.cfg, "engram-dashboard.token"), `${"a".repeat(32)}\n`);
  const r = engCode(e, ["api", "/api/ping", "--port"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /dashboard api: --port must be 1-65535/);
  rmSync(e.base, { recursive: true, force: true });
});

test("api without a path prints usage and exits nonzero", () => {
  const e = env();
  const r = engCode(e, ["api"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /dashboard api <path>/);
  rmSync(e.base, { recursive: true, force: true });
});
