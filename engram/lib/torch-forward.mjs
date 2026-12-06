import { existsSync, readFileSync } from "node:fs";
import { join, dirname, resolve, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { configDir } from "./paths-config.mjs";

const ENGRAM_PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_IN_PLUGIN = join("lib", "cli.mjs");

function installedTorchCli(installedPluginsFile) {
  let plugins;
  try { plugins = JSON.parse(readFileSync(installedPluginsFile, "utf8")).plugins ?? {}; } catch { return null; }
  const installs = Object.entries(plugins).filter(([key]) => key.split("@")[0] === "torch").flatMap(([, entries]) => entries);
  return installs.filter((i) => isAbsolute(i.installPath ?? "")).map((i) => join(i.installPath, CLI_IN_PLUGIN)).find(existsSync) ?? null;
}

export function findTorchCli({ env = process.env, pluginRoot = ENGRAM_PLUGIN_ROOT, configHome = configDir() } = {}) {
  const envPath = env.TORCH_CLI ? resolve(env.TORCH_CLI) : null;
  const siblingPath = join(pluginRoot, "..", "torch", CLI_IN_PLUGIN);
  const installedFile = join(configHome, "plugins", "installed_plugins.json");
  if (envPath && existsSync(envPath)) return { path: envPath };
  if (existsSync(siblingPath)) return { path: siblingPath };
  const installed = installedTorchCli(installedFile);
  if (installed) return { path: installed };
  return {
    error: "engram: the torch CLI was not found. Checked, in order:\n"
      + `  1. env TORCH_CLI${envPath ? ` = ${envPath} (does not exist)` : " (not set)"}\n`
      + `  2. sibling plugin ${resolve(siblingPath)}\n`
      + `  3. installed torch plugin listed in ${installedFile}\n`
      + "Install the torch plugin, or point TORCH_CLI at torch/lib/cli.mjs.",
  };
}

function torchInvocation(found, argv) {
  return found.path.endsWith(".mjs") ? [process.execPath, [found.path, ...argv]] : [found.path, argv];
}

function torchLibDir(lookup) {
  const found = findTorchCli(lookup);
  if (found.error) return null;
  return found.path.endsWith(".mjs") ? dirname(found.path) : join(dirname(found.path), "..", "lib");
}

async function importTorchLib(file, absent, lookup) {
  try {
    const dir = torchLibDir(lookup);
    if (!dir) return { ...absent, unloadable: true };
    if (!existsSync(join(dir, file))) return { ...absent, unloadable: true };
    const loaded = await import(pathToFileURL(join(dir, file)).href);
    return absent ? { ...absent, ...loaded } : loaded;
  } catch {
    return { ...absent, unloadable: true };
  }
}

export const importHandoffCommands = (lookup) => importTorchLib("commands.mjs", { handoffCommands: () => [] }, lookup);

const torchEnv = (cwd) => ({ ...process.env, TORCH_CWD: cwd, TORCH_PROG: "engram" });

export function forwardToTorch(argv, { cwd = process.cwd(), ...lookup } = {}) {
  const found = findTorchCli(lookup);
  if (found.error) { console.error(found.error); return 1; }
  const [command, args] = torchInvocation(found, argv);
  const r = spawnSync(command, args, { cwd, env: torchEnv(cwd), stdio: "inherit" });
  if (r.error) { console.error(`engram: could not run the torch CLI at ${found.path}: ${r.error.message}`); return 1; }
  return r.status ?? 1;
}

export function torchJson(argv, { cwd = process.cwd(), ...lookup } = {}) {
  const found = findTorchCli(lookup);
  if (found.error) throw new Error(found.error);
  const [command, args] = torchInvocation(found, argv);
  const r = spawnSync(command, args, { cwd, env: torchEnv(cwd), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`engram: could not run the torch CLI at ${found.path}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`engram: torch ${argv.join(" ")} exited ${r.status}`);
  return JSON.parse(r.stdout);
}
