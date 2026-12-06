import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { join, dirname, resolve, isAbsolute, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { configDir, findProjectRoot } from "./app-paths-config.mjs";

const ENGRAM_PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_IN_PLUGIN = join("lib", "cli.mjs");
const BARREL = "dashboard-api.mjs";
const NOT_INSTALLED = "the chain plugin is not installed";
const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

const TOO_OLD = "the chain plugin is too old";

function installedChainClis(installedPluginsFile) {
  try {
    const plugins = JSON.parse(readFileSync(installedPluginsFile, "utf8")).plugins ?? {};
    return Object.entries(plugins)
      .filter(([key]) => key.split("@")[0] === "chain")
      .flatMap(([, entries]) => entries)
      .filter((i) => isAbsolute(i?.installPath ?? ""))
      .map((i) => join(i.installPath, CLI_IN_PLUGIN))
      .filter(existsSync);
  } catch {
    return [];
  }
}

function libDirOf(cliPath) {
  const real = realpathSync(cliPath);
  return cliPath.endsWith(".mjs") ? dirname(real) : join(dirname(real), "..", "lib");
}

export function findChainCli({ env = process.env, pluginRoot = ENGRAM_PLUGIN_ROOT, configHome = configDir() } = {}) {
  const envPath = env.CHAIN_CLI ? resolve(env.CHAIN_CLI) : null;
  const siblingPath = join(pluginRoot, "..", "chain", CLI_IN_PLUGIN);
  const installedFile = join(configHome, "plugins", "installed_plugins.json");
  const candidates = [envPath, siblingPath, ...installedChainClis(installedFile)].filter((path) => path && existsSync(path));
  const withoutBarrel = [];
  for (const path of candidates) {
    const libDir = libDirOf(path);
    if (existsSync(join(libDir, BARREL))) return { path, libDir };
    withoutBarrel.push(path);
  }
  if (withoutBarrel.length) {
    return { error: `engram: ${TOO_OLD}: ${withoutBarrel[0]} has no ${BARREL} beside it. Update the chain plugin.`, tooOld: true };
  }
  return {
    error: `engram: ${NOT_INSTALLED}. Checked, in order:\n`
      + `  1. env CHAIN_CLI${envPath ? ` = ${envPath} (does not exist)` : " (not set)"}\n`
      + `  2. sibling plugin ${resolve(siblingPath)}\n`
      + `  3. installed chain plugin listed in ${installedFile}\n`
      + "Install the chain plugin, or point CHAIN_CLI at chain/lib/cli.mjs.",
  };
}

function chainInvocation(found, argv) {
  return found.path.endsWith(".mjs") ? [process.execPath, [found.path, ...argv]] : [found.path, argv];
}

const isDirectory = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };

export function forwardToChain(argv, { cwd = process.cwd(), prog, ...lookup } = {}) {
  const found = findChainCli(lookup);
  if (found.error) { console.error(found.error); return Promise.resolve(1); }
  if (!isDirectory(cwd)) { console.error(`engram: the directory ${cwd} does not exist`); return Promise.resolve(1); }
  const [command, args] = chainInvocation(found, argv);
  const env = { ...process.env, ENGRAM_SERVER_CWD: cwd };
  delete env.CHAIN_PROG;
  if (prog) env.CHAIN_PROG = prog;
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env, stdio: "inherit" });
    const relays = FORWARDED_SIGNALS.map((signal) => {
      const relay = () => child.kill(signal);
      process.on(signal, relay);
      return [signal, relay];
    });
    const finish = (code) => {
      for (const [signal, relay] of relays) process.off(signal, relay);
      done(code);
    };
    child.on("error", (e) => { console.error(`engram: could not run the chain CLI at ${found.path}: ${e.message}`); finish(1); });
    child.on("exit", (code, signal) => finish(code ?? 128 + (osConstants.signals[signal] ?? 1)));
  });
}

export async function runChainHook(hook, lookup) {
  const found = findChainCli(lookup);
  const file = found.libDir && join(found.libDir, "..", "hooks", `${hook}.mjs`);
  if (!file || !existsSync(file)) { console.error(found.tooOld ? found.error : `engram ${hook}: ${NOT_INSTALLED}`); return; }
  (await import(pathToFileURL(file).href)).main();
}

class ChainError extends Error {}

const unavailable = () => { throw new ChainError(`engram: ${NOT_INSTALLED}`); };
const none = () => null;
const emptyList = () => [];

const ABSENT_API = {
  ChainError,
  chainCommands: [{
    name: "chain", order: 19,
    usage: `  engram chain <new|start|status|stop|close|answer> …   drive a chain run (${NOT_INSTALLED})`,
  }],
  CHAIN_DEFAULTS: { free_disk_floor_gb: 0, exclusive_processes: [] },
  chainConfig: () => ({}),
  childEnv: () => ({ ...process.env }),
  exclusivePids: emptyList,
  repoSlug: (cwd) => basename(findProjectRoot(cwd)),
  chainRoot: none,
  autotorchRoot: none,
  processAlive: () => false,
  isRunDir: () => false,
  isCleared: () => false,
  isAutotorch: () => false,
  isRunDirPathInAnyRoot: () => false,
  readDriverPid: none,
  findRunDir: none,
  newestTorch: none,
  openQuestion: none,
  blockedQuestion: none,
  costOnDay: () => 0,
  listRunsAsync: async () => [],
  allRunDirs: emptyList,
  runDirsIn: emptyList,
  generationIndexes: emptyList,
  generationSummaries: emptyList,
  runAssets: emptyList,
  readDriverEvents: emptyList,
  withRunScopeAsync: (_runDirs, fn) => fn(),
  readRun: unavailable, readRunFile: unavailable, readRunAsset: unavailable,
  tailEvents: unavailable, feedFrom: unavailable, lineAt: unavailable,
  questionHash: unavailable, runSettings: unavailable, runState: unavailable, runSummary: unavailable,
  generationState: unavailable, liveSnapshot: unavailable, generationLogFile: unavailable,
  newRun: unavailable, preflight: unavailable, detachDriver: unavailable, answerBlocked: unavailable, stopRun: unavailable, clearRun: unavailable,
  runKey: unavailable, runKeyOf: unavailable, runFiles: unavailable,
  torchPath: unavailable, torchFileName: unavailable, logPath: unavailable, handNotesPath: unavailable,
  driverPidPath: unavailable, donePath: unavailable, stopPath: unavailable, closedPath: unavailable,
  execCwd: unavailable,
};

export const ABSENT_CHAIN_API_NAMES = Object.keys(ABSENT_API).sort();

async function loadChainApi(lookup) {
  const found = findChainCli(lookup);
  if (!found.libDir) {
    if (found.tooOld) console.error(found.error);
    return ABSENT_API;
  }
  try {
    return await import(pathToFileURL(join(found.libDir, BARREL)).href);
  } catch (e) {
    console.error(`engram: could not load the chain plugin at ${found.libDir}: ${e.message}`);
    return ABSENT_API;
  }
}

let defaultApi;

export function importChainApi(lookup) {
  if (lookup) return loadChainApi(lookup);
  defaultApi ??= loadChainApi();
  return defaultApi;
}
