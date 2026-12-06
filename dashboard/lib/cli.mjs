import {
  readFileSync, writeFileSync, existsSync, mkdirSync,
} from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { globalStoreDir, configDir } from "./paths-config.mjs";
import { serve, refuseBind } from "./server.mjs";
import { dashboardConfig, DASHBOARD_DEFAULTS } from "./work-read.mjs";
import { seedGlobalStoreDir } from "./app-store-dirs.mjs";
import { CMD_FLAGS, BOOL_FLAGS, USAGE, CMD_ALIASES } from "./commands/index.mjs";
import { dashboardState } from "./state.mjs";
import { forwardToTorch } from "./torch-forward.mjs";
import { forwardToChain } from "./chain-forward.mjs";

const CWD = process.env.ENGRAM_SERVER_CWD || process.cwd();
delete process.env.ENGRAM_SERVER_CWD;

// ---- arg parsing -----------------------------------------------------------
// Valueless flags must not consume the following token (else a positional body
// gets eaten, e.g. `stash --yes "body"`).
function parseArgs(argv) {
  const flags = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2);
      if (BOOL_FLAGS.has(key)) { flags[key] = true; continue; }
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) { flags[key] = next; i++; }
      else flags[key] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}

// parseArgs accepts any `--key`, so a flag a command does not read used to be
// absorbed in silence and resurface as a downstream "no body" or a no-op — which
// reads as a broken command rather than a typo. Checked against the registry's
// per-command flags before dispatch so the wrong name is named.
function unknownFlagError(cmd, flags) {
  const known = CMD_FLAGS[cmd];
  if (!known) return null;
  const bad = Object.keys(flags).filter((k) => k !== "help" && !known.includes(k));
  if (!bad.length) return null;
  return `dashboard ${cmd}: unknown flag${bad.length > 1 ? "s" : ""} ${bad.map((b) => `--${b}`).join(", ")}\n`
    + `${cmd} takes: ${known.map((k) => `--${k}`).join(" ")}\n`
    + `\n${USAGE[cmd]}`;
}

function cmdState(flags) {
  if (flags.json !== true) { console.error(USAGE.state); process.exit(1); }
  console.log(JSON.stringify(dashboardState(CWD)));
}

function forward(argv) {
  process.exitCode = forwardToTorch(argv, { cwd: CWD });
}

async function cmdConfig(flags, pos, argv) {
  if (flags.json === true && pos[0] === "prepare") return forward(argv);
  if (flags.json === true && pos[0] === "autofire") return forwardChain(["config", "autofire", "--json"]);
  console.error(USAGE.config);
  process.exitCode = 1;
}

const autotorchCommand = (name) => async (flags, pos) => {
  if (flags.json !== true) { console.error(USAGE[name]); process.exitCode = 1; return; }
  await forwardChain([name, "--json", ...pos]);
};

async function forwardChain(chainArgv, options = {}) {
  process.exitCode = await forwardToChain(chainArgv, { cwd: CWD, ...options });
}

// Open a URL in the default browser. Overridable via ENGRAM_BROWSER (machine-
// generic; no hardcoded opener path). A missing/failed opener is non-fatal —
// the URL is already printed for the user to open by hand.
function openBrowser(url) {
  const custom = process.env.ENGRAM_BROWSER;
  const opts = { stdio: "ignore", timeout: 5000 };
  try {
    if (custom) execFileSync(custom, [url], opts);
    else if (process.platform === "darwin") execFileSync("open", [url], opts);
    else if (process.platform === "win32") execFileSync("cmd", ["/c", "start", "", url], opts);
    else execFileSync("xdg-open", [url], opts);
  } catch { /* no opener — printed URL is the fallback */ }
}

function cmdDashboard(flags) {
  const host = typeof flags.on === "string" ? flags.on : process.env.ENGRAM_DASHBOARD_ON;
  if (host) return dashboardOn(host, flags);
  const bind = typeof flags.bind === "string" ? flags.bind : "127.0.0.1";
  const hosts = typeof flags["allow-host"] === "string" ? flags["allow-host"].split(",").map((h) => h.trim()).filter(Boolean) : [];
  const alwaysOn = flags["always-on"] === true;
  const teamCfg = dashboardConfig(CWD).team;
  let team = null;
  if (teamCfg?.enabled === true) {
    const refused = refuseBind(teamCfg.bind);
    if (refused) { console.error(`dashboard dashboard: team listener: ${refused}`); process.exit(1); }
    const teamPort = teamCfg.port === undefined ? DASHBOARD_DEFAULTS.team.port : Number(teamCfg.port);
    if (!Number.isInteger(teamPort) || teamPort < 0 || teamPort > 65535) { console.error("dashboard dashboard: team listener: port must be 0-65535"); process.exit(1); }
    team = { bind: String(teamCfg.bind).trim(), port: teamPort, hosts: Array.isArray(teamCfg.hosts) ? teamCfg.hosts.map(String) : [] };
  }
  serve({
    cwd: CWD, port: Number(flags.port) || 0, bind, hosts, alwaysOn, team,
    ...(alwaysOn ? { token: standingToken() } : {}),
    onListen: ({ port, token, idleMs, team: teamListen }) => {
      const url = `http://${bind}:${port}/#t=${token}`;
      console.log(`engram dashboard — ${url}`);
      for (const h of hosts) console.log(`                   http://${h}:${port}/#t=${token}`);
      if (teamListen) console.log(`team listener  — http://${teamListen.bind}:${teamListen.port}/  (no token)`);
      console.log(idleMs === null ? "always on; Ctrl-C to stop." : `exits ${Math.round(idleMs / 1000)}s after the tab stops heartbeating; Ctrl-C to stop now.`);
      if (!flags["no-open"]) openBrowser(url);
    },
  });
}

async function cmdApi(flags, pos) {
  const path = pos[0];
  if (!path || !path.startsWith("/")) { console.error("dashboard api <path> [--port N]   e.g. dashboard api /api/ping"); process.exit(1); }
  const port = flags.port === undefined ? 4747 : typeof flags.port === "string" ? Number(flags.port) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error("dashboard api: --port must be 1-65535"); process.exit(1); }
  const tokenFile = join(configDir(), "engram-dashboard.token");
  if (!existsSync(tokenFile)) { console.error(`dashboard api: no token at ${tokenFile}. dashboard api talks to the always-on dashboard: start it with \`dashboard dashboard --always-on --port ${port}\``); process.exit(1); }
  const token = readFileSync(tokenFile, "utf8").trim();
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { "x-engram-token": token } });
  } catch (e) {
    console.error(`dashboard api: no dashboard on 127.0.0.1:${port} (${e.cause?.code || e.cause?.errors?.[0]?.code || e.message})`);
    process.exit(1);
  }
  const body = await res.text();
  if (!res.ok) {
    console.error(`dashboard api: ${res.status} ${path}: ${body.trim()}`);
    if (res.status === 403) console.error(`dashboard api talks to the always-on dashboard (dashboard dashboard --always-on --port ${port}); a plain dashboard dashboard has a different token. Point at the right one with --port.`);
    process.exit(1);
  }
  process.stdout.write(body);
}

// An always-on dashboard keeps one token across restarts so a bookmarked URL keeps working.
function standingToken() {
  const file = join(configDir(), "engram-dashboard.token");
  if (existsSync(file)) {
    const t = readFileSync(file, "utf8").trim();
    if (/^[a-f0-9]{32}$/.test(t)) return t;
  }
  const t = randomBytes(16).toString("hex");
  mkdirSync(configDir(), { recursive: true });
  writeFileSync(file, `${t}\n`, { mode: 0o600 });
  return t;
}

// Same path under ~ on the remote, so the dashboard reads the store of the matching project.
function remoteCd() {
  const rel = relative(homedir(), CWD);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return "cd ~";
  return `cd ~/'${rel.replace(/'/g, "'\\''")}'`;
}

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer().once("error", rej);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => res(port)); });
  });
}

// An SSH session on macOS cannot read the locked login keychain, so chains launched from it would run `claude` logged out.
const UNLOCK_KEYCHAIN = "{ ! command -v security >/dev/null || security show-keychain-info >/dev/null 2>&1 || security unlock-keychain; }";

async function dashboardOn(host, flags) {
  const local = await freePort();
  const port = Number(flags.port) || 49152 + Math.floor(Math.random() * 16000);
  const remote = `${remoteCd()} && ${UNLOCK_KEYCHAIN}; dashboard dashboard --no-open --port ${port}`;
  const ssh = spawn("ssh", ["-tt", "-o", "ExitOnForwardFailure=yes", "-L", `${local}:127.0.0.1:${port}`, host, remote],
    { stdio: ["inherit", "pipe", "inherit"] });
  let out = ""; let opened = false;
  ssh.stdout.on("data", (d) => {
    if (opened) return void process.stdout.write(d);
    out += d;
    const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/#t=[a-f0-9]+/);
    if (!m) return;
    opened = true;
    const url = m[0].replace(/:\d+\//, `:${local}/`);
    process.stdout.write(out.replace(m[0], `${url}  (${host})`));
    if (!flags["no-open"]) openBrowser(url);
  });
  ssh.on("error", (e) => { console.error(`dashboard dashboard --on ${host}: ${e.message}`); process.exit(1); });
  ssh.on("exit", (code) => process.exit(code ?? 1));
}

const cmdChain = (flags, pos, argv) => forwardChain(argv.slice(1), { prog: "dashboard chain" });

const HELP = `dashboard — the work board, chains and torch state on native Claude Code primitives\n\n${Object.values(USAGE).join("\n")}`;

const HANDLERS = {
  state: (flags) => cmdState(flags),
  resume: (flags, pos, argv) => forward(argv),
  fit: (flags, pos, argv) => forward(argv),
  torch: (flags, pos, argv) => forward(argv),
  stash: (flags, pos, argv) => forward(argv),
  config: cmdConfig,
  "autotorch-state": autotorchCommand("autotorch-state"),
  "autotorch-root": autotorchCommand("autotorch-root"),
  dashboard: (flags) => cmdDashboard(flags),
  api: (flags, pos) => cmdApi(flags, pos),
  chain: cmdChain,
};

export function main(argv) {
  seedGlobalStoreDir(globalStoreDir());
  const [cmd, ...rest] = argv;
  const { flags, pos } = parseArgs(rest);
  const canon = CMD_ALIASES[cmd] || cmd;

  // `-h` never reaches parseArgs (single dash), so it would land in pos and be
  // taken for a positional body. Both spellings answer before anything is read.
  if (USAGE[canon] && (flags.help === true || rest.includes("-h"))) {
    console.log(USAGE[canon]);
    return;
  }
  const flagErr = unknownFlagError(canon, flags);
  if (flagErr) { console.error(flagErr); process.exit(1); }

  if (Object.hasOwn(HANDLERS, canon)) return HANDLERS[canon](flags, pos, argv);
  switch (cmd) {
    case undefined: case "help": case "--help": case "-h": return console.log(HELP);
    default: console.error(`unknown command: ${cmd}\n`); console.log(HELP); process.exit(1);
  }
}

main(process.argv.slice(2));
