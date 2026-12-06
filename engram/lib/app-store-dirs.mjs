// Where the app keeps its own files and checks plugin records: store folders only the dashboard CLI can name, read from `dashboard state --json`.
import { isAbsolute } from "node:path";
import { runEngram, runEngramSync, existingDir } from "./engram-cli.mjs";
import { configDir } from "./app-paths-config.mjs";

const RETRY_AFTER_MS = 30000;

export class StoreUnknownError extends Error {}

// Keyed by configDir(), the value the child computes from the same CLAUDE_CONFIG_DIR and HOME it inherits.
// Only a folder is kept for good. A failed lookup is not retried inside RETRY_AFTER_MS, and at most one lookup per key is in flight.
const knownGlobalStores = new Map();
const failedLookups = new Map();
const lookupsInFlight = new Set();

const absolute = (value) => (typeof value === "string" && isAbsolute(value) ? value : null);

const globalStoreFrom = (state) => {
  const dir = absolute(state?.globalStore);
  return dir ? { dir } : { reason: "dashboard state --json named no absolute globalStore" };
};

function settle(key, { dir, reason }) {
  if (dir) { knownGlobalStores.set(key, dir); failedLookups.delete(key); } else failedLookups.set(key, { at: Date.now(), reason });
  return dir ?? null;
}

// The global store depends only on the environment, so the child starts from the config dir, not a process cwd that may have been deleted.
// Blocks until the child answers: for start-up only, never a poll.
export function warmGlobalStoreDir() {
  const key = configDir();
  if (knownGlobalStores.has(key)) return knownGlobalStores.get(key);
  try { return settle(key, globalStoreFrom(runEngramSync(existingDir(key), ["state", "--json"]))); } catch (e) { return settle(key, { reason: e.message }); }
}

function lookUpInBackground(key) {
  if (lookupsInFlight.has(key)) return;
  lookupsInFlight.add(key);
  runEngram(existingDir(key), ["state", "--json"])
    .then(globalStoreFrom, (e) => ({ reason: e.message }))
    .then((answer) => settle(key, answer))
    .finally(() => lookupsInFlight.delete(key));
}

// Never spawns synchronously: a miss answers null and starts one background lookup, unless one just failed.
export function globalStoreDir() {
  const key = configDir();
  if (knownGlobalStores.has(key)) return knownGlobalStores.get(key);
  if (Date.now() - (failedLookups.get(key)?.at ?? -Infinity) >= RETRY_AFTER_MS) lookUpInBackground(key);
  return null;
}

// For a write: no folder means no write, never a guessed path.
export function requireGlobalStoreDir() {
  const dir = globalStoreDir();
  if (dir) return dir;
  throw new StoreUnknownError(`the global store folder is unknown (${failedLookups.get(configDir())?.reason ?? "the lookup has not answered yet"})`);
}

// For a process that already holds the plugin's own answer: it never needs to spawn for it.
export function seedGlobalStoreDir(dir) {
  const checked = absolute(dir);
  if (checked) knownGlobalStores.set(configDir(), checked);
}
