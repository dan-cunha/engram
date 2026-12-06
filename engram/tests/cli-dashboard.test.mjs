// dashboard CLI integration tests — dashboard. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { get } from "node:http";
import { BIN, env } from "./cli-helpers.mjs";

// Replaces the old serve-once contract: the UI needs more than one request.
test("dashboard holds the port across requests, then exits when the heartbeat stops", async () => {
  const e = env();
  const child = spawn(BIN, ["dashboard", "--no-open", "--port", "0"], {
    cwd: e.proj, env: { ...process.env, CLAUDE_CONFIG_DIR: e.cfg, ENGRAM_DASHBOARD_ON: "", ENGRAM_DASHBOARD_TIMEOUT_MS: "500" },
  });
  const exited = new Promise((res) => child.on("exit", res));
  const url = await new Promise((res, rej) => {
    let out = "";
    const t = setTimeout(() => { child.kill(); rej(new Error("dashboard never printed a URL")); }, 10000);
    t.unref?.();
    child.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/#t=[a-f0-9]+/);
      if (m) { clearTimeout(t); res(m[0]); }
    });
  });
  const base = url.split("#")[0];
  const page = (u) => new Promise((res, rej) => {
    get(u, (r) => { let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => res({ status: r.statusCode, body: b })); })
      .on("error", rej);
  });
  const first = await page(base);
  const second = await page(base);
  assert.equal(first.status, 200, "served the SPA");
  assert.match(first.body, /<title>engram · [^<]+<\/title>/, "the dashboard SPA");
  assert.equal(second.status, 200, "port still listening on a second request");
  assert.equal(await exited, 0, "exits itself once nothing heartbeats");
  rmSync(e.base, { recursive: true, force: true });
});

test("dashboard --on tunnels to the host's dashboard and opens it on a local port", async () => {
  const e = env();
  const bin = join(e.base, "bin");
  mkdirSync(bin);
  const argsFile = join(e.base, "ssh-args");
  const openedFile = join(e.base, "opened");
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\necho 'engram dashboard — http://127.0.0.1:61000/#t=abc123'\n`);
  writeFileSync(join(bin, "opener"), `#!/bin/sh\necho "$1" > '${openedFile}'\n`);
  chmodSync(join(bin, "ssh"), 0o755);
  chmodSync(join(bin, "opener"), 0o755);
  const child = spawn(BIN, ["dashboard", "--on", "box", "--port", "61000"], {
    cwd: e.proj, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ENGRAM_BROWSER: join(bin, "opener") },
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  assert.equal(await new Promise((res) => child.on("exit", res)), 0);
  const args = readFileSync(argsFile, "utf8").trim().split("\n");
  const fwd = args[args.indexOf("-L") + 1].match(/^(\d+):127\.0\.0\.1:61000$/);
  assert.ok(fwd, `forwards a local port to remote 61000: ${args.join(" ")}`);
  assert.equal(args.at(-2), "box");
  assert.match(args.at(-1), /^cd ~ && \{ .*security unlock-keychain; \}; dashboard dashboard --no-open --port 61000$/);
  const opened = readFileSync(openedFile, "utf8").trim();
  assert.equal(opened, `http://127.0.0.1:${fwd[1]}/#t=abc123`, "opens the local end of the tunnel");
  assert.match(out, new RegExp(`127\\.0\\.0\\.1:${fwd[1]}/#t=abc123  \\(box\\)`));
  rmSync(e.base, { recursive: true, force: true });
});
