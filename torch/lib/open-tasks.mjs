import { readFileSync } from "node:fs";

const MARKERS = ["async_launched", "backgroundTaskId", "task-notification", "resumedAgentId", "revivedAgentId", "Successfully stopped task:", "SessionStart:resume", '"persistent":', '"background":true'];
const NOTIFICATION_TASK_ID = /<task-id>([^<]+)<\/task-id>/;
const STOP_MESSAGE = /^Successfully stopped task: /;
const STOP_TEXT = /Successfully stopped task: ([^\s"(]+)/;

function launchedId(rec) {
  const result = rec.toolUseResult;
  if (!result || typeof result !== "object") return null;
  if (result.isAsync === true && result.status === "async_launched" && result.agentId) return result.agentId;
  if (result.status === "async_launched" && result.taskId) return result.taskId;
  if (result.status === "forked" && result.background === true && result.agentId) return result.agentId;
  if (result.taskId && typeof result.persistent === "boolean") return result.taskId;
  return result.backgroundTaskId ?? result.resumedAgentId ?? result.revivedAgentId ?? null;
}

function toolUseIdOf(rec) {
  const blocks = Array.isArray(rec.message?.content) ? rec.message.content : [];
  return blocks.find((b) => b?.type === "tool_result")?.tool_use_id ?? null;
}

function notificationText(rec) {
  if (rec.type === "user") {
    return rec.origin?.kind === "task-notification" && typeof rec.message?.content === "string" ? rec.message.content : null;
  }
  const queued = rec.attachment;
  if (queued?.type !== "queued_command" || queued.commandMode !== "task-notification") return null;
  return typeof queued.prompt === "string" ? queued.prompt : null;
}

function isResumeStart(rec) {
  const hook = rec.attachment;
  return hook?.hookName === "SessionStart:resume" && hook.type !== "async_hook_response";
}

function notifiedId(rec) {
  const text = notificationText(rec);
  return text ? NOTIFICATION_TASK_ID.exec(text)?.[1] ?? null : null;
}

function stoppedId(rec) {
  const result = rec.toolUseResult;
  if (result && typeof result === "object") return STOP_MESSAGE.test(result.message ?? "") ? result.task_id ?? null : null;
  const blocks = Array.isArray(rec.message?.content) ? rec.message.content : [];
  const text = blocks.find((b) => b?.type === "tool_result" && !b.is_error)?.content;
  return typeof text === "string" ? STOP_TEXT.exec(text)?.[1] ?? null : null;
}

export function openTasks(transcript) {
  const lastLaunch = new Map();
  const lastDone = new Map();
  const seenToolUse = new Set();
  const lines = transcript.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!MARKERS.some((m) => lines[i].includes(m))) continue;
    let rec;
    try { rec = JSON.parse(lines[i]); } catch { continue; }
    if ((rec.type !== "user" && rec.type !== "attachment") || rec.isSidechain) continue;
    if (isResumeStart(rec)) { lastLaunch.clear(); continue; }
    const done = notifiedId(rec);
    if (done) { lastDone.set(done, i); continue; }
    if (rec.type !== "user") continue;
    const toolUseId = toolUseIdOf(rec);
    if (toolUseId) {
      if (seenToolUse.has(toolUseId)) continue;
      seenToolUse.add(toolUseId);
    }
    const stopped = stoppedId(rec);
    if (stopped) { lastDone.set(stopped, i); continue; }
    const id = launchedId(rec);
    if (id) lastLaunch.set(id, i);
  }
  return [...lastLaunch].filter(([id, at]) => at > (lastDone.get(id) ?? -1)).map(([id]) => id);
}

export function openTasksOfFile(path) {
  return openTasks(readFileSync(path, "utf8"));
}

export function openTaskIds(transcriptPath) {
  if (!transcriptPath) return [];
  try { return openTasksOfFile(transcriptPath); } catch (err) { return err?.code === "ENOENT" ? [] : null; }
}

export function runningTasksText(ids) {
  return ids?.length ? `still running: ${ids.join(", ")}` : "still running";
}

export function idsMeanOpen(ids) {
  return ids === null || ids.length > 0;
}

export function hasOpenTasks(transcriptPath) {
  return idsMeanOpen(openTaskIds(transcriptPath));
}
