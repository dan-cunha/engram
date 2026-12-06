// Transcript extract: assistant text and tool-call labels per generation; never tool inputs or results.
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { importChainApi } from "./chain-forward.mjs";
import { scrub } from "./scrub.mjs";

const { readDriverEvents, generationIndexes, torchPath, torchFileName, logPath, handNotesPath } = await importChainApi();

const MAX_LOG_BYTES = 24 << 20;
const MAX_STEPS = 500;
const TEXT_CHARS = 6000;
const LABEL_CHARS = 160;
const TORCH_CHARS = 20000;

const FILE_KEY = { Read: "file_path", Edit: "file_path", Write: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path" };
const OUTCOME_KINDS = new Set(["generation-ended", "done", "check-failed", "blocked", "closed", "next-repeated", "retrying", "review-generation", "gave-up"]);
const ENDING_KINDS = new Set(["done", "check-failed", "blocked", "closed"]);
const ENDING_HOWS = new Set(["exit", "idle-killed"]);
const isEnding = (e) => ENDING_KINDS.has(e.kind) || (e.kind === "generation-ended" && ENDING_HOWS.has(e.how));

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
const text1 = (v) => (typeof v === "string" && v.trim() ? v.trim().split("\n")[0] : null);

export function relPath(path, cwd) {
  if (typeof path !== "string" || !path) return null;
  const home = homedir();
  if (cwd && path.startsWith(`${cwd}/`)) return path.slice(cwd.length + 1);
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path;
}

export function toolLabel(name, input, cwd) {
  const i = input && typeof input === "object" ? input : {};
  let label = null;
  if (FILE_KEY[name]) label = relPath(i[FILE_KEY[name]], cwd);
  else if (name === "Bash") label = text1(i.description);
  else if (name === "Skill") label = text1(i.skill);
  else if (name === "Agent" || name === "Task") label = text1(i.description) ?? text1(i.subagent_type);
  else if (name === "Glob") label = text1(i.pattern);
  else if (name === "Grep") label = relPath(i.path, cwd);
  return label ? scrub(clip(label, LABEL_CHARS)) : null;
}

const toolName = (n) => (typeof n === "string" ? scrub(clip(n, 80)) : "tool");

export function stepsOf(file, cwd) {
  let size = 0;
  try { size = statSync(file).size; } catch { return { steps: [], truncated: false }; }
  if (size > MAX_LOG_BYTES) return { steps: [], truncated: true };
  const steps = [];
  let truncated = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"assistant"')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e?.type !== "assistant" || e.parent_tool_use_id != null) continue;
    for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
      let step = null;
      if (b?.type === "text" && typeof b.text === "string" && b.text.trim() && !/^Goal set:/.test(b.text)) step = { kind: "text", text: scrub(clip(b.text.trim(), TEXT_CHARS)) };
      else if (b?.type === "tool_use") step = { kind: "tool", tool: toolName(b.name), label: toolLabel(b.name, b.input, cwd) };
      if (!step) continue;
      if (steps.length >= MAX_STEPS) { truncated = true; break; }
      steps.push(step);
    }
    if (truncated) break;
  }
  return { steps, truncated };
}

function outcomeLine(event) {
  return scrub((event.textWithoutSpend ?? event.text).replace(/\$\d[\d.,]*/g, "").replace(/\s+/g, " ").trim());
}

const memo = new Map();
const MEMO_MAX = 24;

export function runTranscript(runDir, cwd) {
  const logs = generationIndexes(runDir).map((n) => {
    const p = logPath(runDir, n);
    try { const s = statSync(p); return `${n}:${s.size}:${s.mtimeMs}`; } catch { return `${n}:-`; }
  }).join("|");
  let handNotes = "-";
  try { const s = statSync(handNotesPath(runDir)); handNotes = `${s.size}:${s.mtimeMs}`; } catch {}
  const driver = readDriverEvents(runDir);
  const stamp = `${logs}|${handNotes}|${driver.length}|${driver.at(-1)?.ts ?? ""}|${cwd}`;
  const hit = memo.get(runDir);
  if (hit && hit.stamp === stamp) return hit.value;

  const generations = generationIndexes(runDir).map((n) => {
    const lines = driver.filter((l) => l.gen === n);
    const launch = lines.find((l) => l.kind === "launch");
    const end = lines.findLast(isEnding);
    const torchFile = torchPath(runDir, n);
    const torch = existsSync(torchFile) ? scrub(clip(readFileSync(torchFile, "utf8").trim(), TORCH_CHARS)) : null;
    const log = logPath(runDir, n);
    const { steps, truncated } = existsSync(log) ? stepsOf(log, cwd) : { steps: [], truncated: false };
    return {
      n,
      startedAt: launch?.ts ?? null,
      endedAt: end?.ts ?? null,
      outcome: lines.filter((l) => OUTCOME_KINDS.has(l.kind)).map((l) => ({ ts: l.ts, text: outcomeLine(l) })),
      torch: torch === null ? null : { file: torchFileName(n), body: torch },
      steps,
      truncated,
    };
  });
  const value = {
    generations,
    notes: driver.filter((l) => l.kind === "stopped" || (l.kind === "note" && l.gen === null)).map((l) => ({ ts: l.ts, text: outcomeLine(l) })),
  };
  if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value);
  memo.set(runDir, { stamp, value });
  return value;
}
