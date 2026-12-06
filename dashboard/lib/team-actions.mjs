// Team write log — one JSON line per team write at <global store>/team-actions.log; a record, not an identity.
import { appendFileSync, mkdirSync, openSync, readSync, closeSync, fstatSync } from "node:fs";
import { join } from "node:path";
import { globalStoreDir, requireGlobalStoreDir } from "./app-store-dirs.mjs";

const TAIL_BYTES = 64 << 10;
const TAIL_LINES = 20;
const WHO_CHARS = 80;
const TEXT_CHARS = 200;

const LOG_FILE = "team-actions.log";
const clip = (v, n) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);

export function logTeamAction({ who, from, action, run, text }, now = new Date()) {
  const line = { at: now.toISOString(), who: clip(who, WHO_CHARS), from: typeof from === "string" ? from : null, action, run, text: clip(text, TEXT_CHARS) };
  try {
    const dir = requireGlobalStoreDir();
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, LOG_FILE), JSON.stringify(line) + "\n");
  } catch (e) { console.error(`engram dashboard: could not record team action: ${e.message}`); }
}

export function readTeamActions() {
  const dir = globalStoreDir();
  if (!dir) return [];
  let fd;
  try {
    fd = openSync(join(dir, LOG_FILE), "r");
    const size = fstatSync(fd).size, start = Math.max(0, size - TAIL_BYTES), buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const rows = buf.toString("utf8").split("\n").slice(start ? 1 : 0).filter(Boolean).slice(-TAIL_LINES);
    return rows.flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }).reverse();
  } catch { return []; } finally { if (fd !== undefined) closeSync(fd); }
}
