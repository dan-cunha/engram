// Shared headless-Chrome harness for dashboard tests: boots the real dashboard and a CDP-driven Chrome. Skips when no Chrome is installed.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

export const BIN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "bin", "dashboard");
export const CHROME = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => existsSync(p));
export const skip = CHROME ? false : "no Chrome installed";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GROUP_DEATH_TIMEOUT_MS = 10000;
const trackedGroups = new Set();

const killGroup = (pgid) => { try { process.kill(-pgid, "SIGKILL"); } catch {} };
const groupAlive = (pgid) => { try { process.kill(-pgid, 0); return true; } catch { return false; } };

async function waitGroupGone(pgid, ms) {
  const deadline = Date.now() + ms;
  while (groupAlive(pgid)) {
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for process group ${pgid} to die`);
    await sleep(25);
  }
}

// A pgid stays reserved while any member lives; once the group is empty the pid may be recycled, so it must leave the exit-time kill list.
function trackGroup(child) {
  const pgid = child.pid;
  if (!pgid) return;
  trackedGroups.add(pgid);
  const untrackWhenGone = () => {
    if (groupAlive(pgid)) setTimeout(untrackWhenGone, 100).unref(); else trackedGroups.delete(pgid);
  };
  child.once("exit", untrackWhenGone);
}

process.on("exit", () => trackedGroups.forEach(killGroup));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  const onSignal = () => {
    trackedGroups.forEach(killGroup);
    process.off(signal, onSignal);
    process.kill(process.pid, signal);
  };
  process.on(signal, onSignal);
}

const exitedPromise = (child, describe) => new Promise((res) => {
  child.once("exit", (code, signal) => res(describe(`exit code ${code}, signal ${signal}`)));
  child.once("error", (err) => res(describe(`spawn error ${err.message}`)));
});

export async function bootDashboard(e) {
  const child = spawn(BIN, ["dashboard", "--no-open", "--port", "0"], { cwd: e.proj, env: { ...process.env, CLAUDE_CONFIG_DIR: e.cfg, ENGRAM_DASHBOARD_ON: "", ENGRAM_DASHBOARD_TIMEOUT_MS: "60000" }, detached: true });
  const pgid = child.pid;
  trackGroup(child);
  const exited = exitedPromise(child, () => {});
  let stopping = null;
  const stop = () => stopping ??= (async () => {
    if (pgid) killGroup(pgid);
    await exited;
    if (pgid) await waitGroupGone(pgid, GROUP_DEATH_TIMEOUT_MS);
  })();
  let out = "";
  let url;
  try {
    url = await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("no URL from dashboard: " + out)), 15000);
      const on = (d) => { out += d; const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/#t=[a-f0-9]+/); if (m) { clearTimeout(t); res(m[0]); } };
      child.stdout.on("data", on); child.stderr.on("data", on);
      child.on("exit", (c) => { clearTimeout(t); rej(new Error(`dashboard exited ${c}: ${out}`)); });
    });
  } catch (err) {
    await stop().catch(() => {});
    throw err;
  }
  return { url, stop };
}

const BOOT_TIMEOUT_MS = 30000;
const CDP_TIMEOUT_MS = 30000;
const ANIMATION_WAIT_MS = 2000;

async function withTimeout(promise, ms, what) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms); })]);
  } finally { clearTimeout(timer); }
}

// The disable-features flag stops macOS Chrome from cloning its app bundle per launch, which triggers a Gatekeeper "Verifying" popup.
// Chrome runs as a process group (detached) so that closing kills its helpers too; a helper that outlives the browser process keeps writing into the profile dir.
export async function bootChrome(dir) {
  const child = spawn(CHROME, ["--headless=new", "--disable-features=MacAppCodeSignClone,MacAppCodeSignCloneRenameAsBundle", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--window-size=1400,900", "about:blank"], { stdio: ["ignore", "ignore", "pipe"], detached: true });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
  const pgid = child.pid;
  let ended = null;
  const exited = exitedPromise(child, (why) => { ended = why; });
  trackGroup(child);
  let ws = null;
  const waiting = new Map();
  const rejectAll = (reason) => { for (const w of waiting.values()) w.rej(new Error(reason)); waiting.clear(); };
  let closing = null;
  const CLOSED = "Chrome was closed";
  const close = () => closing ??= (async () => {
    ws?.close();
    if (pgid) killGroup(pgid);
    await exited;
    if (pgid) await waitGroupGone(pgid, GROUP_DEATH_TIMEOUT_MS);
    rejectAll(CLOSED);
  })();
  try {
    const file = join(dir, "DevToolsActivePort");
    const endpoint = await withTimeout((async () => {
      for (;;) {
        if (ended) throw new Error(`Chrome ended before DevTools was ready (${ended}): ${stderr.trim()}`);
        const lines = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
        if (lines.length >= 2) return lines;
        await sleep(50);
      }
    })(), BOOT_TIMEOUT_MS, "Chrome to write DevToolsActivePort");
    ws = new WebSocket(`ws://127.0.0.1:${endpoint[0]}${endpoint[1]}`);
    await withTimeout(new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("CDP connect failed")); }), BOOT_TIMEOUT_MS, "the CDP connection");
  } catch (err) {
    await close().catch(() => {});
    throw err;
  }
  let id = 0;
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.rej(new Error(msg.error.message)); else w.res(msg.result);
  };
  ws.onclose = () => rejectAll(closing ? CLOSED : "the CDP connection closed");
  child.once("exit", () => rejectAll(closing ? CLOSED : `Chrome exited unexpectedly (${ended})`));
  const send = (method, params = {}, sessionId) => {
    if (closing) return Promise.reject(new Error(CLOSED));
    if (ended) return Promise.reject(new Error(`Chrome exited unexpectedly (${ended})`));
    if (ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("the CDP connection is not open"));
    const n = ++id;
    const reply = new Promise((res, rej) => { waiting.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params, sessionId })); });
    return withTimeout(reply, CDP_TIMEOUT_MS, `CDP ${method}`).finally(() => waiting.delete(n));
  };
  return { send, close };
}

export async function openPage(chrome, url) {
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (method, params) => chrome.send(method, params, sessionId);
  await cdp("Page.enable");
  await cdp("Page.bringToFront");
  await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp("Page.navigate", { url });
  const js = async (expr) => {
    const r = await cdp("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description || ""));
    return r.result.value;
  };
  const until = async (expr, what) => {
    for (let i = 0; i < 100; i++) { try { if (await js(expr)) return; } catch {} await sleep(100); }
    throw new Error("timed out waiting for " + what + "; at " + await js("location.hash + ' | ' + document.body.innerText.slice(0, 400)").catch(() => "?"));
  };
  const hit = (selector) => js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; const top = document.elementFromPoint(x, y); return top && el.contains(top) ? { x, y } : null; })()`);
  const settleAnimations = () => js(`(async () => { const deadline = Date.now() + ${ANIMATION_WAIT_MS}; for (let live; (live = document.getAnimations().filter((a) => a.playState === "running" || a.playState === "pending").filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)).length && Date.now() < deadline;) await Promise.race([Promise.allSettled(live.map((a) => a.finished)), new Promise((r) => setTimeout(r, deadline - Date.now()))]); return true; })()`);
  const locate = async (selector, what) => {
    let box = null;
    for (let i = 0; i < 50 && !box; i++) { await settleAnimations(); box = await hit(selector); if (!box) await sleep(100); }
    assert.ok(box, `nothing ${what} for ${selector}`);
    return box;
  };
  const click = async (selector) => {
    const box = await locate(selector, "clickable");
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
  };
  const hover = async (selector) => {
    const box = await locate(selector, "hoverable");
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  };
  return { js, until, click, hover, cdp, close: () => chrome.send("Target.closeTarget", { targetId }).catch(() => {}) };
}
