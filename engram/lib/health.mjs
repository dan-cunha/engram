// Host health for the dashboard header: what would stop a chain generation from starting or finishing.
import { cpus, loadavg, totalmem, freemem, homedir, platform } from "node:os";
import { execFile } from "node:child_process";
import { statfsSync, statSync, existsSync, readFileSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { findProjectRoot } from "./app-paths-config.mjs";
import { importChainApi } from "./chain-forward.mjs";
import { commandProviders } from "./work.mjs";

const { childEnv, exclusivePids, chainConfig, CHAIN_DEFAULTS, chainRoot, autotorchRoot } = await importChainApi();

const GB = 1024 ** 3;
const SLOW_FRESH_MS = 60000;
const PROBE_TIMEOUT_MS = 15000;
const RANK = { ok: 0, unknown: 1, warn: 2, bad: 3 };
const DARWIN = platform() === "darwin";

const gb = (n) => `${(n / GB).toFixed(n >= 100 * GB ? 0 : 1)} GB`;
const tilde = (p) => p.startsWith(homedir()) ? "~" + p.slice(homedir().length) : p;

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: PROBE_TIMEOUT_MS, maxBuffer: 4 << 20, encoding: "utf8", ...opts }, (err, stdout) => {
      resolve({ ok: !err, code: err?.code, out: String(stdout || "") });
    });
  });
}

export function gradeDisk(free, floor) {
  return free < floor * GB ? "bad" : free < floor * 1.5 * GB ? "warn" : "ok";
}

export function gradeMemory(availPct) {
  return availPct < 10 ? "bad" : availPct < 20 ? "warn" : "ok";
}

export function gradeLoad(perCore) {
  return perCore > 2 ? "bad" : perCore > 1 ? "warn" : "ok";
}

function diskChecks(cwd, floor) {
  const seen = new Set();
  const out = [];
  for (const p of [chainRoot(), autotorchRoot(), findProjectRoot(cwd) || cwd].filter(Boolean)) {
    if (!existsSync(p)) continue;
    let dev, s;
    try { dev = statSync(p).dev; s = statfsSync(p); } catch { continue; }
    if (seen.has(dev)) continue;
    seen.add(dev);
    const free = s.bavail * s.bsize, total = s.blocks * s.bsize;
    out.push({
      key: `disk:${p}`, group: "Machine", label: "Disk", value: `${gb(free)} free`, level: gradeDisk(free, floor),
      detail: `${tilde(p)} · ${gb(total)} volume · chains refuse to start under ${floor} GB`,
      tag: `Disk ${gb(free)}`,
    });
  }
  return out;
}

async function memoryCheck() {
  const total = totalmem();
  let pct = Math.round((freemem() / total) * 100), swap = "";
  if (DARWIN) {
    const r = await run("sysctl", ["-n", "kern.memorystatus_level", "vm.swapusage"]);
    const [level, usage = ""] = r.out.trim().split("\n");
    if (r.ok && /^\d+$/.test(level)) pct = Number(level);
    const used = usage.match(/used = ([\d.]+)M/);
    if (used) swap = ` · swap ${gb(Number(used[1]) * 1024 ** 2)} used`;
  }
  return {
    key: "memory", group: "Machine", label: "Memory", value: `${pct}% available`, level: gradeMemory(pct),
    detail: `${gb(total)} installed${swap}`, tag: `Memory ${pct}%`,
  };
}

function cpuCheck() {
  const cores = cpus().length || 1;
  const [one, five] = loadavg();
  const perCore = five / cores;
  return {
    key: "cpu", group: "Machine", label: "CPU", value: `load ${one.toFixed(1)}`, level: gradeLoad(perCore),
    detail: `${cores} cores · 5-min load ${five.toFixed(1)} (${Math.round(perCore * 100)}% of capacity)`, tag: "CPU busy",
  };
}

async function claudeProcs() {
  const r = await run("ps", ["-Ao", "rss=,comm="]);
  if (!r.ok) return { key: "claude", group: "Claude", label: "Claude sessions", value: "unknown", level: "unknown", detail: "ps failed" };
  let n = 0, rss = 0;
  for (const line of r.out.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(.+)$/);
    if (m && basename(m[2]) === "claude") { n++; rss += Number(m[1]) * 1024; }
  }
  return { key: "claude", group: "Claude", label: "Claude sessions", value: String(n), level: "ok", detail: `${gb(rss)} resident across all claude processes` };
}

export function requiredNodeMajor() {
  try {
    const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"));
    return Number(/\d+/.exec(pkg.engines?.node ?? "")?.[0]) || null;
  } catch { return null; }
}

export function nodeCheck(version = process.versions.node, required = requiredNodeMajor()) {
  if (!required) return null;
  const ok = Number(version.split(".")[0]) >= required;
  return ok
    ? { key: "node", group: "Chains", label: "Node", value: version, level: "ok", detail: `engram needs node >= ${required}` }
    : { key: "node", group: "Chains", label: "Node", value: version, level: "bad", detail: `engram needs node >= ${required}; upgrade node`, tag: "Node too old" };
}

function exclusiveCheck(names) {
  if (!names.length) return null;
  const found = exclusivePids(names);
  return found.length
    ? { key: "exclusive", group: "Chains", label: "Exclusive processes", value: found.map((e) => e.split(":")[0]).join(", "), level: "bad", detail: "chains refuse to start while one runs", tag: "Exclusive process running" }
    : { key: "exclusive", group: "Chains", label: "Exclusive processes", value: "none", level: "ok", detail: "chains refuse to start while one runs" };
}

async function authCheck() {
  const r = await run("claude", ["auth", "status"], { env: childEnv() });
  if (r.code === "ENOENT") return { key: "auth", group: "Claude", label: "Claude login", value: "claude not on PATH", level: "bad", detail: "generations cannot launch", tag: "No claude" };
  let j = null;
  try { j = JSON.parse(r.out); } catch {}
  if (j?.loggedIn) return { key: "auth", group: "Claude", label: "Claude login", value: "logged in", level: "ok", detail: [j.authMethod, j.subscriptionType].filter(Boolean).join(" · ") };
  if (!r.ok || j) return { key: "auth", group: "Claude", label: "Claude login", value: "logged out", level: "bad", detail: "run `claude auth login`; over SSH, `security unlock-keychain` first", tag: "Logged out" };
  return { key: "auth", group: "Claude", label: "Claude login", value: "unknown", level: "unknown", detail: "`claude auth status` printed no JSON" };
}

async function apiCheck() {
  const t = Date.now();
  try {
    await fetch("https://api.anthropic.com", { method: "HEAD", signal: AbortSignal.timeout(8000) });
    const ms = Date.now() - t;
    return { key: "api", group: "Claude", label: "Anthropic API", value: `reachable · ${ms} ms`, level: ms > 3000 ? "warn" : "ok", detail: "api.anthropic.com", tag: "API slow" };
  } catch (e) {
    return { key: "api", group: "Claude", label: "Anthropic API", value: "unreachable", level: "bad", detail: `api.anthropic.com · ${e.cause?.code || e.name}`, tag: "API down" };
  }
}

async function thermalCheck() {
  if (!DARWIN) return null;
  const r = await run("pmset", ["-g", "therm"]);
  const m = r.out.match(/CPU_Speed_Limit\s*=\s*(\d+)/);
  const limit = m ? Number(m[1]) : 100;
  return {
    key: "thermal", group: "Machine", label: "Thermal", value: limit < 100 ? `throttled to ${limit}%` : "not throttled",
    level: limit < 50 ? "bad" : limit < 100 ? "warn" : "ok", detail: "macOS CPU speed limit", tag: "Throttled",
  };
}

async function powerCheck() {
  if (!DARWIN) return null;
  const r = await run("pmset", ["-g", "batt"]);
  if (!r.ok) return null;
  const pct = r.out.match(/(\d+)%/);
  const battery = /'Battery Power'/.test(r.out);
  const p = pct ? Number(pct[1]) : null;
  return {
    key: "power", group: "Machine", label: "Power", value: battery ? `battery${p != null ? ` ${p}%` : ""}` : "AC power",
    level: battery ? (p != null && p < 15 ? "bad" : "warn") : "ok",
    detail: battery ? "the Mac sleeps on a closed lid or a dead battery, which stalls runs" : p != null ? `battery ${p}%` : "",
    tag: "On battery",
  };
}

const isText = (v) => typeof v === "string" && v.trim() !== "";

export function providerChecks(name, stdout) {
  let out;
  try { out = JSON.parse(stdout); } catch { return null; }
  if (!Array.isArray(out?.checks)) return null;
  return out.checks
    .filter((c) => c && isText(c.label) && isText(c.value) && c.level in RANK)
    .map((c, i) => ({
      key: `${name}:${isText(c.key) ? c.key : i}`, group: isText(c.group) ? c.group : name, label: c.label, value: c.value, level: c.level,
      detail: typeof c.detail === "string" ? c.detail : "", ...(isText(c.tag) ? { tag: c.tag } : {}),
    }));
}

async function providerHealth(p, cwd) {
  const r = await run(p.command[0], p.command.slice(1), { cwd });
  const checks = r.ok ? providerChecks(p.name, r.out) : null;
  if (checks) return checks;
  return [{
    key: `${p.name}:provider`, group: p.name, label: p.name, value: "unknown", level: "unknown",
    detail: `\`${p.command.join(" ")}\` ${r.ok ? "printed no checks JSON" : `failed${r.code ? ` (${r.code})` : ""}`}`,
  }];
}

export function worst(checks) {
  return checks.reduce((w, c) => RANK[c.level] > RANK[w] ? c.level : w, "ok");
}

let slow = null;
let slowPending = null;

function slowChecks() {
  if (slow && Date.now() - slow.at < SLOW_FRESH_MS) return slow.checks;
  slowPending ??= Promise.all([authCheck(), apiCheck()])
    .then((checks) => { slow = { at: Date.now(), checks }; return checks; })
    .finally(() => { slowPending = null; });
  return slow ? slow.checks : slowPending;
}

export async function healthReport(cwd) {
  const chain = chainConfig(cwd);
  const floor = Number(chain.free_disk_floor_gb) || CHAIN_DEFAULTS.free_disk_floor_gb;
  const [mem, procs, therm, power, gated, ...provided] = await Promise.all([
    memoryCheck(), claudeProcs(), thermalCheck(), powerCheck(), slowChecks(),
    ...commandProviders(cwd, "health").map((p) => providerHealth(p, cwd)),
  ]);
  const checks = [nodeCheck(), ...gated, ...provided.flat(), exclusiveCheck(chain.exclusive_processes ?? CHAIN_DEFAULTS.exclusive_processes), ...diskChecks(cwd, floor), mem, cpuCheck(), therm, power, procs].filter(Boolean);
  return { at: Date.now(), level: worst(checks), checks };
}
