import { readFileSync, existsSync, readdirSync, openSync, closeSync, statSync, fstatSync, readSync, realpathSync } from "node:fs";
import { join, isAbsolute, sep, extname } from "node:path";
import { homedir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import { configDir } from "./paths.mjs";
import { parseFrontmatter } from "./text.mjs";
import { unwrap, legacySenderNames } from "./peer-names.mjs";
import { repoRunsDir, repoSlugs, runDirOf, isRunDir, driverEventsPath, handNotesPath, logPath, generationLogs, runFiles } from "./run-layout.mjs";
import { ChainError } from "./chain-core.mjs";

export function driverJsonlEvents(runDir) {
  const file = driverEventsPath(runDir);
  return existsSync(file) ? tailEvents(file, 0, parseAfterTornPrefix).events.filter((e) => typeof e?.kind === "string") : [];
}

export function readDriverEvents(runDir) {
  return withHandNotes(driverJsonlEvents(runDir), runDir);
}

const LOG_LINE_BREAK = /\r?\n/;
const ZONED_STAMP_LINE = /^(\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d))\s+(.*)$/;

function withHandNotes(events, runDir) {
  let raw;
  try { raw = readFileSync(handNotesPath(runDir), "utf8"); } catch { return events; }
  const notes = [];
  for (const line of raw.split(LOG_LINE_BREAK)) {
    const stamped = ZONED_STAMP_LINE.exec(line);
    if (!stamped || !Number.isFinite(Date.parse(stamped[1]))) continue;
    const [, ts, text] = stamped;
    const after = events.findLastIndex((e) => Date.parse(e.ts) <= Date.parse(ts)) + 1;
    const latest = events.slice(0, after).findLast((e) => Number.isInteger(e.gen));
    notes.push({ after, note: { ts, kind: "note", gen: latest?.gen ?? null, text, display: text } });
  }
  if (!notes.length) return events;
  const notesAfter = (index) => notes.filter((n) => n.after === index).map((n) => n.note);
  return [...notesAfter(0), ...events.flatMap((e, i) => [e, ...notesAfter(i + 1)])];
}

// A torn line has no newline, so the next event is appended onto it; the event is the part from a later "{" that parses.
function parseAfterTornPrefix(line) {
  try { return JSON.parse(line); } catch {}
  for (let start = line.indexOf("{", 1); start > 0; start = line.indexOf("{", start + 1)) {
    try { return JSON.parse(line.slice(start)); } catch {}
  }
  throw new SyntaxError("no event in line");
}

export function tailEvents(file, fromByte = 0, parseLine = JSON.parse) {
  const { buf: tail } = readFrom(file, fromByte);
  const lastNewline = tail.lastIndexOf(0x0a);
  if (lastNewline < 0) return { events: [], next: fromByte };
  const events = [];
  for (const line of tail.subarray(0, lastNewline).toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    try { events.push(parseLine(line)); } catch {}
  }
  return { events, next: fromByte + lastNewline + 1 };
}

const isTopLevel = (e) => e.parent_tool_use_id == null;
const contentBlocks = (e) => (Array.isArray(e.message?.content) ? e.message.content : []);

const NON_BLOCKING_RATE_STATUSES = new Set(["allowed", "allowed_warning"]);

export function isBlockingRateStatus(status) {
  return typeof status === "string" && !NON_BLOCKING_RATE_STATUSES.has(status);
}

function isRateLimitHit(event) {
  return event?.type === "rate_limit_event" && isBlockingRateStatus(event.rate_limit_info?.status);
}

const TOOL_SUMMARY_CHARS = 120;
const SAID_LINES = 20;
const SIGNATURE_BYTES = 64;

function openToolSummary(block) {
  const input = block.input || {};
  const summary = input.command ?? input.file_path ?? input.pattern ?? JSON.stringify(input);
  return { name: block.name, summary: String(summary).slice(0, TOOL_SUMMARY_CHARS) };
}

function newAttempt(startAt) {
  return {
    startAt, init: null, initAt: null, firstStamp: null, lastStamp: null, resultStamp: null, cost: null, turns: 0, resultTurns: null, contextTokens: null,
    lastEventType: null, rateLimited: false, openTools: new Map(), said: [], usage: new Map(), spawns: new Map(),
  };
}

function absorb(attempts, e, at) {
  const isInit = e.type === "system" && e.subtype === "init";
  let a = attempts.at(-1);
  if (!a || (isInit && a.init && a.init.sessionId !== (e.session_id ?? null))) {
    a = newAttempt(at);
    attempts.push(a);
  }
  if (isInit && !a.init) {
    a.init = { sessionId: e.session_id ?? null, model: e.model ?? null, timestamp: e.timestamp ?? null, cwd: e.cwd ?? null, plugins: Array.isArray(e.plugins) ? e.plugins : [] };
    a.initAt = at;
  }
  if (e.timestamp) { a.firstStamp ??= e.timestamp; a.lastStamp = e.timestamp; }
  a.lastEventType = e.type ?? null;
  a.rateLimited = isRateLimitHit(e);
  if (e.type === "result") {
    a.resultStamp = e.timestamp;
    if (typeof e.num_turns === "number") a.resultTurns = (a.resultTurns ?? 0) + e.num_turns;
    if (typeof e.total_cost_usd === "number") a.cost = e.total_cost_usd;
  } else if (e.type === "assistant") {
    absorbAssistant(a, e);
  } else if (e.type === "user") {
    for (const b of contentBlocks(e)) if (b?.type === "tool_result") a.openTools.delete(b.tool_use_id);
  }
}

function absorbAssistant(a, e) {
  const usage = e.message?.usage;
  if (usage) {
    a.usage.set(e.message.id ?? a.usage.size, {
      cacheRead: usage.cache_read_input_tokens || 0, cacheCreate: usage.cache_creation_input_tokens || 0, output: usage.output_tokens || 0,
    });
  }
  for (const b of contentBlocks(e)) {
    if (b?.type === "text" && typeof b.text === "string") a.said.push(...b.text.split("\n").filter((l) => l.trim()));
    if (b?.type === "tool_use" && isTopLevel(e)) a.openTools.set(b.id, openToolSummary(b));
    if (b?.type === "tool_use" && isTopLevel(e) && SPAWN_TOOLS.has(b.name)) {
      a.spawns.set(b.id, { type: b.input?.subagent_type || "general-purpose", model: b.input?.model ?? null, effort: b.input?.effort ?? null, seen: null });
    }
  }
  const spawn = a.spawns.get(e.parent_tool_use_id);
  if (spawn && !spawn.seen && e.message?.model && e.message.model !== "<synthetic>") spawn.seen = e.message.model;
  if (a.said.length > SAID_LINES) a.said.splice(0, a.said.length - SAID_LINES);
  if (!isTopLevel(e)) return;
  a.turns++;
  if (!usage || e.isSidechain || e.message?.model === "<synthetic>") return;
  const tokens = (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
  if (tokens > 0) a.contextTokens = tokens;
}

function absorbLines(attempts, buf, baseOffset) {
  let start = 0;
  for (let nl = buf.indexOf(0x0a, start); nl >= 0; nl = buf.indexOf(0x0a, start)) {
    const line = buf.toString("utf8", start, nl);
    if (line.trim()) {
      let event = null;
      try { event = JSON.parse(line); } catch {}
      if (event) absorb(attempts, event, baseOffset + start);
    }
    start = nl + 1;
  }
  return start;
}

function readRange(fd, start, length) {
  const buf = Buffer.alloc(Math.max(0, length));
  let got = 0;
  while (got < buf.length) {
    const n = readSync(fd, buf, got, buf.length - got, start + got);
    if (!n) break;
    got += n;
  }
  return got === buf.length ? buf : buf.subarray(0, got);
}

// Memoizes the parse of a log by (path, size, mtimeMs) and continues a grown log from its last complete line. Derived
// state (liveness, run state) is never stored here. The tail signature catches a log that was rewritten rather than appended to.
const logMemo = new Map();

export function logState(file) {
  let stat;
  try { stat = statSync(file); } catch { logMemo.delete(file); return { attempts: [] }; }
  let entry = logMemo.get(file);
  if (entry && entry.size === stat.size && entry.mtimeMs === stat.mtimeMs) return entry;
  let fd;
  try { fd = openSync(file, "r"); } catch { return entry ?? { attempts: [] }; }
  try {
    const { size, mtimeMs } = fstatSync(fd);
    const appended = entry && size >= entry.offset && readRange(fd, entry.offset - entry.signature.length, entry.signature.length).equals(entry.signature);
    if (!appended) entry = { offset: 0, signature: Buffer.alloc(0), attempts: [] };
    const chunk = readRange(fd, entry.offset, size - entry.offset);
    entry.offset += absorbLines(entry.attempts, chunk, entry.offset);
    entry.signature = readRange(fd, Math.max(0, entry.offset - SIGNATURE_BYTES), Math.min(SIGNATURE_BYTES, entry.offset));
    entry.size = size;
    entry.mtimeMs = mtimeMs;
    logMemo.set(file, entry);
    return entry;
  } finally {
    closeSync(fd);
  }
}

const SPAWN_TOOLS = new Set(["Agent", "Task"]);
const agentDefs = new Map();

function agentDefinition(type, init) {
  const [plugin, name] = type.includes(":") ? type.split(":", 2) : [null, type];
  const dirs = plugin
    ? (init?.plugins ?? []).filter((p) => p.name === plugin && p.path).map((p) => join(p.path, "agents"))
    : [init?.cwd && join(init.cwd, ".claude", "agents"), join(homedir(), ".claude", "agents")].filter(Boolean);
  for (const dir of dirs) {
    const file = join(dir, `${name}.md`);
    let mtimeMs;
    try { mtimeMs = statSync(file).mtimeMs; } catch { continue; }
    const hit = agentDefs.get(file);
    if (hit?.mtimeMs === mtimeMs) return hit.fm;
    let fm = {};
    try { fm = parseFrontmatter(readFileSync(file, "utf8")).fm; } catch {}
    agentDefs.set(file, { mtimeMs, fm });
    return fm;
  }
  return {};
}

// Groups an attempt's subagent spawns by type, model and effort. Model is the one the subagent's log shows; effort is the spawn's own or its definition's.
function subagentsOf(a) {
  const groups = new Map();
  for (const s of a.spawns.values()) {
    const def = agentDefinition(s.type, a.init);
    const model = s.seen ?? s.model ?? def.model ?? null;
    const effort = s.effort ?? def.effort ?? null;
    const key = `${s.type}\0${model}\0${effort}`;
    const g = groups.get(key) ?? { type: s.type, model, effort, count: 0 };
    g.count++;
    groups.set(key, g);
  }
  return [...groups.values()];
}

export function summarizeAttempt(a) {
  return {
    sessionId: a.init?.sessionId ?? null,
    model: a.init?.model ?? null,
    startedAt: a.init?.timestamp ?? a.firstStamp ?? null,
    endedAt: a.resultStamp ?? a.lastStamp ?? null,
    turns: a.resultTurns ?? a.turns,
    cost: a.cost,
    contextTokens: a.contextTokens,
    lastEventType: a.lastEventType,
    rateLimited: a.rateLimited,
    subagents: subagentsOf(a),
  };
}

export function attemptsOf(runDir, n) {
  return logState(logPath(runDir, n)).attempts.map(summarizeAttempt);
}

export function costSoFar(runDir) {
  let total = 0;
  for (const { file } of generationLogs(runDir)) {
    for (const a of logState(file).attempts) total += a.cost ?? 0;
  }
  return total;
}

// Sums attempt costs whose result landed on the local calendar day of `now`, cleared runs included.
export function costOnDay(now = new Date()) {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  let cost = 0;
  const runs = new Set();
  for (const slug of repoSlugs()) {
    const repoDir = repoRunsDir(slug);
    if (!statSync(repoDir).isDirectory()) continue;
    for (const run of readdirSync(repoDir)) {
      const runDir = runDirOf(slug, run);
      if (!isRunDir(runDir)) continue;
      for (const { file } of generationLogs(runDir)) {
        const { mtimeMs } = statSync(file);
        if (mtimeMs < from) continue;
        for (const a of logState(file).attempts) {
          const at = Date.parse(a.resultStamp ?? a.lastStamp) || mtimeMs;
          if (a.cost == null || !(at >= from && at < to)) continue;
          cost += a.cost;
          runs.add(runDir);
        }
      }
    }
  }
  return { cost, runs: runs.size, day: new Date(from).toISOString() };
}

// ---- dashboard messages: delivery state from the session transcript -----------------

// Claude Code's transcript queue-operation records are an undocumented internal format; a Claude Code update can change them.
// `dequeue` carries no content: it pops the oldest queued item, so every enqueue is tracked, not only the dashboard's.
const transcriptMemo = new Map();

export function transcriptPath(cwd, sessionId) {
  return join(configDir(), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
}

function applyQueueOperation(state, e, legacyNames) {
  if (e.operation === "enqueue") {
    const text = unwrap(e.content, legacyNames);
    const message = text === null ? null : { ts: e.timestamp ?? null, text, state: "queued", deliveredAt: null };
    if (message) state.messages.push(message);
    state.queue.push({ content: e.content, message });
    return;
  }
  const at = e.operation === "dequeue" ? 0 : e.operation === "remove" ? state.queue.findIndex((q) => q.content === e.content) : -1;
  if (at < 0) return;
  const [item] = state.queue.splice(at, 1);
  if (item?.message) Object.assign(item.message, { state: "delivered", deliveredAt: e.timestamp ?? null });
}

function absorbQueueOperations(state, buf, legacyNames) {
  let start = 0;
  for (let nl = buf.indexOf(0x0a, start); nl >= 0; nl = buf.indexOf(0x0a, start)) {
    const line = buf.toString("utf8", start, nl);
    start = nl + 1;
    if (!line.includes('"queue-operation"')) continue;
    let event = null;
    try { event = JSON.parse(line); } catch {}
    if (event?.type === "queue-operation") applyQueueOperation(state, event, legacyNames);
  }
  return start;
}

function transcriptMessages(file, cwd) {
  let stat;
  try { stat = statSync(file); } catch { transcriptMemo.delete(file); return []; }
  let entry = transcriptMemo.get(file);
  if (entry && entry.size === stat.size && entry.mtimeMs === stat.mtimeMs) return entry.messages;
  let fd;
  try { fd = openSync(file, "r"); } catch { return entry?.messages ?? []; }
  try {
    const { size, mtimeMs } = fstatSync(fd);
    const appended = entry && size >= entry.offset && readRange(fd, entry.offset - entry.signature.length, entry.signature.length).equals(entry.signature);
    if (!appended) entry = { offset: 0, signature: Buffer.alloc(0), queue: [], messages: [] };
    let legacyNames;
    try {
      entry.offset += absorbQueueOperations(entry, readRange(fd, entry.offset, size - entry.offset), () => (legacyNames ??= legacySenderNames(cwd)));
    } catch (e) {
      transcriptMemo.delete(file);
      throw e;
    }
    entry.signature = readRange(fd, Math.max(0, entry.offset - SIGNATURE_BYTES), Math.min(SIGNATURE_BYTES, entry.offset));
    entry.size = size;
    entry.mtimeMs = mtimeMs;
    transcriptMemo.set(file, entry);
    return entry.messages;
  } finally {
    closeSync(fd);
  }
}

export function dashboardMessages(cwd, sessionIds) {
  return [...new Set(sessionIds.filter(Boolean))]
    .flatMap((sessionId) => transcriptMessages(transcriptPath(cwd, sessionId), cwd).map((m, i) => ({ id: `${sessionId}:${i}`, ...m })))
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
}

// ---- feed: a generation log normalized for the dashboard ---------------------

const FEED_ITEM_LIMIT = 1500;
const FEED_INPUT_CHARS = 4096;
const FEED_PREVIEW_CHARS = 3000;
const FEED_SUMMARY_CHARS = 200;
const LINE_CAP_BYTES = 4 << 20;
const RUN_FILE_CAP_BYTES = 2 << 20;

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max)}… [${text.length - max} more chars]` : text;
}

function clipInput(value) {
  if (typeof value === "string") return clip(value, FEED_INPUT_CHARS);
  if (Array.isArray(value)) return value.map(clipInput);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clipInput(v)]));
  return value;
}

function toolSummary(input) {
  const picked = input?.command ?? input?.file_path ?? input?.pattern ?? input?.description;
  const text = typeof picked === "string" ? picked.split("\n")[0] : JSON.stringify(input ?? {});
  return text.slice(0, FEED_SUMMARY_CHARS);
}

function resultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b) => (b?.type === "text" ? b.text ?? "" : b?.type === "image" ? "[image]" : "")).filter(Boolean).join("\n");
}

const imageCount = (content) => (Array.isArray(content) ? content.filter((b) => b?.type === "image").length : 0);

function feedItemsOf(e, at) {
  const base = { at, ts: e.timestamp ?? null };
  const parent = e.parent_tool_use_id ?? null;
  if (e.type === "system") {
    if (e.subtype === "init") return [{ ...base, kind: "attempt", sessionId: e.session_id ?? null, model: e.model ?? null }];
    if (e.subtype === "task_started") return [{ ...base, kind: "task", taskId: e.task_id ?? null, toolUseId: e.tool_use_id ?? null, description: e.description ?? "", status: "started" }];
    if (e.subtype === "task_notification") return [{ ...base, kind: "task", taskId: e.task_id ?? null, toolUseId: e.tool_use_id ?? null, description: e.summary ?? "", status: e.status ?? "" }];
    return [];
  }
  if (e.type === "rate_limit_event") {
    const info = e.rate_limit_info;
    return isBlockingRateStatus(info?.status) ? [{ ...base, kind: "rate", status: info.status, resetsAt: info.resetsAt ?? null }] : [];
  }
  if (e.type === "result") {
    return [{ ...base, kind: "end", cost: e.total_cost_usd ?? null, turns: e.num_turns ?? null, durationMs: e.duration_ms ?? null, isError: Boolean(e.is_error), subtype: e.subtype ?? null }];
  }
  const items = [];
  for (const b of contentBlocks(e)) {
    if (e.type === "assistant" && b?.type === "text" && b.text?.trim()) items.push({ ...base, kind: "text", text: b.text, parent });
    else if (e.type === "assistant" && b?.type === "thinking" && b.thinking?.trim()) items.push({ ...base, kind: "thinking", text: b.thinking, parent });
    else if (e.type === "assistant" && b?.type === "tool_use") {
      items.push({ ...base, kind: "tool", id: b.id, name: b.name, summary: toolSummary(b.input), input: clipInput(b.input ?? {}), parent });
    } else if (e.type === "user" && b?.type === "tool_result") {
      const text = resultText(b.content);
      items.push({ ...base, kind: "result", toolUseId: b.tool_use_id, isError: Boolean(b.is_error), preview: text.slice(0, FEED_PREVIEW_CHARS), truncated: text.length > FEED_PREVIEW_CHARS, ...(imageCount(b.content) && { images: imageCount(b.content) }), parent });
    }
  }
  return items;
}

function readFrom(file, fromByte) {
  let fd;
  try { fd = openSync(file, "r"); } catch { return { buf: Buffer.alloc(0), size: 0 }; }
  try {
    const { size } = fstatSync(fd);
    return { buf: fromByte < size ? readRange(fd, fromByte, size - fromByte) : Buffer.alloc(0), size };
  } finally {
    closeSync(fd);
  }
}

export function feedFrom(file, fromByte = 0, limit = FEED_ITEM_LIMIT) {
  const { buf, size } = readFrom(file, fromByte);
  let items = [];
  let start = 0;
  for (let nl = buf.indexOf(0x0a, start); nl >= 0 && items.length < limit; nl = buf.indexOf(0x0a, start)) {
    const line = buf.toString("utf8", start, nl);
    let event = null;
    try { if (line.trim()) event = JSON.parse(line); } catch {}
    if (event) items.push(...feedItemsOf(event, fromByte + start));
    start = nl + 1;
  }
  if (items.some((i) => i.kind === "attempt")) {
    const attempts = logState(file).attempts;
    items = items.filter((item) => {
      if (item.kind !== "attempt") return true;
      const index = attempts.findLastIndex((a) => a.startAt <= item.at);
      item.attempt = Math.max(1, index + 1);
      return index < 0 || attempts[index].initAt === item.at;
    });
  }
  return { items, next: fromByte + start, size };
}

export function lineAt(file, at) {
  if (!Number.isSafeInteger(at) || at < 0) throw new ChainError("at must be a byte offset");
  let fd;
  try { fd = openSync(file, "r"); } catch { throw new ChainError("no such generation log"); }
  try {
    const { size } = fstatSync(fd);
    if (at >= size) throw new ChainError("at is past the end of the log");
    if (at > 0 && readRange(fd, at - 1, 1)[0] !== 0x0a) throw new ChainError("at is not the start of a line");
    const chunks = [];
    let length = 0;
    for (let pos = at; pos < size; ) {
      const chunk = readRange(fd, pos, Math.min(1 << 16, size - pos));
      const nl = chunk.indexOf(0x0a);
      const used = nl < 0 ? chunk.length : nl;
      chunks.push(chunk.subarray(0, used));
      length += used;
      if (length > LINE_CAP_BYTES) throw new ChainError(`line is larger than ${LINE_CAP_BYTES} bytes`);
      if (nl >= 0) {
        try { return { event: JSON.parse(Buffer.concat(chunks).toString("utf8")) }; } catch { throw new ChainError("line is not a JSON event"); }
      }
      pos += chunk.length;
    }
    throw new ChainError("line is not complete yet");
  } finally {
    closeSync(fd);
  }
}

// ---- run files ---------------------------------------------------------------

export function readRunFile(runDir, path) {
  if (typeof path !== "string" || !runFiles(runDir).includes(path)) throw new ChainError("not a readable run file");
  const real = realpathSync(join(runDir, path));
  if (!real.startsWith(realpathSync(runDir) + sep)) throw new ChainError("not a readable run file");
  const fd = openSync(real, "r");
  try {
    const { size } = fstatSync(fd);
    const start = Math.max(0, size - RUN_FILE_CAP_BYTES);
    return { path, text: readRange(fd, start, size - start).toString("utf8"), truncated: start > 0 };
  } finally {
    closeSync(fd);
  }
}

// ---- assets: every file a run touched through the file tools -------------------

const ASSET_ACTIONS = { Read: "read", Write: "write", Edit: "edit", MultiEdit: "edit", NotebookEdit: "edit" };
const KIND_EXTENSIONS = {
  image: "png jpg jpeg gif webp svg avif bmp",
  doc: "md mdx txt rst pdf",
  data: "json jsonl yaml yml toml csv tsv xml lock",
  code: "js mjs cjs ts tsx jsx php py rb go rs java kt swift c h cpp css scss sass less html htm vue svelte sh zsh bash sql",
};
const KIND_OF_EXTENSION = new Map(Object.entries(KIND_EXTENSIONS).flatMap(([kind, list]) => list.split(" ").map((ext) => [ext, kind])));
const MEDIA_TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  avif: "image/avif", bmp: "image/bmp", pdf: "application/pdf",
};
const ASSET_IMAGE_CAP_BYTES = 15 << 20;
const ASSET_TEXT_CAP_BYTES = 1 << 20;
const BINARY_SNIFF_BYTES = 8192;
const TOOL_USE_MARK = Buffer.from('"tool_use"');
const TOOL_RESULT_MARK = Buffer.from('"tool_result"');
const ASSET_SCAN_CACHE_LIMIT = 64;

const extensionOf = (path) => extname(path).slice(1).toLowerCase();
const assetKind = (path) => KIND_OF_EXTENSION.get(extensionOf(path)) ?? "other";

function pendingUsesOf(event, pending) {
  if (event.type !== "assistant") return;
  for (const b of contentBlocks(event)) {
    const action = b?.type === "tool_use" ? ASSET_ACTIONS[b.name] : undefined;
    const path = b?.input?.file_path ?? b?.input?.notebook_path;
    if (action && typeof b.id === "string" && typeof path === "string" && isAbsolute(path)) pending.set(b.id, { path, action, ts: event.timestamp ?? null });
  }
}

function settleUses(event, scan) {
  if (event.type !== "user") return;
  for (const b of contentBlocks(event)) {
    const use = b?.type === "tool_result" ? scan.pending.get(b.tool_use_id) : undefined;
    if (!use) continue;
    scan.pending.delete(b.tool_use_id);
    if (b.is_error) continue;
    scan.uses.push(use);
    scan.paths.add(use.path);
  }
}

const assetScans = new Map();

function scanAssetUses(file) {
  let fd;
  try { fd = openSync(file, "r"); } catch { assetScans.delete(file); return null; }
  try {
    const { size, mtimeMs } = fstatSync(fd);
    let scan = assetScans.get(file);
    assetScans.delete(file);
    if (scan && scan.size === size && scan.mtimeMs === mtimeMs) {
      assetScans.set(file, scan);
      return scan;
    }
    const appended = scan && size >= scan.offset && readRange(fd, scan.offset - scan.signature.length, scan.signature.length).equals(scan.signature);
    if (!appended) scan = { offset: 0, signature: Buffer.alloc(0), pending: new Map(), uses: [], paths: new Set() };
    const buf = readRange(fd, scan.offset, size - scan.offset);
    let start = 0;
    for (let nl = buf.indexOf(0x0a, start); nl >= 0; nl = buf.indexOf(0x0a, start)) {
      const line = buf.subarray(start, nl);
      const isUse = line.includes(TOOL_USE_MARK);
      if (isUse || (scan.pending.size && line.includes(TOOL_RESULT_MARK))) {
        try {
          const event = JSON.parse(line.toString("utf8"));
          if (isUse) pendingUsesOf(event, scan.pending);
          settleUses(event, scan);
        } catch {}
      }
      start = nl + 1;
    }
    scan.offset += start;
    scan.signature = readRange(fd, Math.max(0, scan.offset - SIGNATURE_BYTES), Math.min(SIGNATURE_BYTES, scan.offset));
    scan.size = size;
    scan.mtimeMs = mtimeMs;
    assetScans.set(file, scan);
    if (assetScans.size > ASSET_SCAN_CACHE_LIMIT) assetScans.delete(assetScans.keys().next().value);
    return scan;
  } finally {
    closeSync(fd);
  }
}

function runAssetScans(runDir) {
  return generationLogs(runDir).map(({ n, file }) => ({ gen: n, scan: scanAssetUses(file) })).filter((s) => s.scan);
}

function statAsset(path) {
  try {
    const st = statSync(path);
    return st.isFile() ? { exists: true, size: st.size } : { exists: false, size: null };
  } catch {
    return { exists: false, size: null };
  }
}

export function runAssets(runDir) {
  const byPath = new Map();
  for (const { gen, scan } of runAssetScans(runDir)) {
    for (const { path, action, ts } of scan.uses) {
      let a = byPath.get(path);
      if (!a) byPath.set(path, a = { path, kind: assetKind(path), actions: { read: 0, write: 0, edit: 0 }, gens: new Set(), firstTs: null, lastTs: null });
      a.actions[action]++;
      a.gens.add(gen);
      if (ts && (!a.firstTs || ts < a.firstTs)) a.firstTs = ts;
      if (ts && (!a.lastTs || ts > a.lastTs)) a.lastTs = ts;
    }
  }
  const assets = [...byPath.values()].map((a) => ({ ...a, gens: [...a.gens].sort((x, y) => x - y), ...statAsset(a.path) }));
  assets.sort((a, b) => (b.lastTs ?? "").localeCompare(a.lastTs ?? ""));
  return { assets };
}

export function readRunAsset(runDir, path) {
  if (typeof path !== "string" || !runAssetScans(runDir).some(({ scan }) => scan.paths.has(path))) return null;
  const asset = { kind: assetKind(path), ...statAsset(path) };
  const mediaType = MEDIA_TYPES[extensionOf(path)] ?? null;
  const result = { path, kind: asset.kind, exists: asset.exists, size: asset.size, mediaType, truncated: false };
  if (!asset.exists) return result;
  let fd;
  try { fd = openSync(path, "r"); } catch { return { ...result, exists: false, size: null }; }
  try {
    if (asset.kind === "image") {
      if (asset.size > ASSET_IMAGE_CAP_BYTES) return { ...result, truncated: true };
      return { ...result, base64: readRange(fd, 0, asset.size).toString("base64") };
    }
    const buf = readRange(fd, 0, Math.min(asset.size, ASSET_TEXT_CAP_BYTES));
    if (mediaType || buf.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { ...result, mediaType: mediaType ?? "application/octet-stream" };
    const truncated = asset.size > ASSET_TEXT_CAP_BYTES;
    // write() holds back a trailing partial character instead of emitting U+FFFD
    const text = truncated ? new StringDecoder("utf8").write(buf) : buf.toString("utf8");
    return { ...result, mediaType: "text/plain", text, truncated };
  } finally {
    closeSync(fd);
  }
}
