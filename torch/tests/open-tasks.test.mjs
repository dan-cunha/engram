// Open background tasks read from fixture transcripts. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openTasks, hasOpenTasks, openTaskIds, idsMeanOpen } from "../lib/open-tasks.mjs";

const jsonl = (...recs) => recs.map((r) => JSON.stringify(r)).join("\n") + "\n";
const toolResult = (toolUseId) => ({ message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: "launched" }] } });
const agentLaunch = (agentId, toolUseId = `toolu_${agentId}`, over = {}) => ({
  type: "user", ...toolResult(toolUseId), toolUseResult: { isAsync: true, status: "async_launched", agentId }, ...over,
});
const bashLaunch = (taskId, toolUseId = `toolu_${taskId}`, over = {}) => ({
  type: "user", ...toolResult(toolUseId), toolUseResult: { stdout: "", backgroundTaskId: taskId }, ...over,
});
const resume = (agentId, toolUseId) => ({
  type: "user", ...toolResult(toolUseId), toolUseResult: { success: true, message: `Resuming agent ${agentId}`, resumedAgentId: agentId },
});
const monitorLaunch = (taskId, persistent = false, toolUseId = `toolu_${taskId}`) => ({
  type: "user", ...toolResult(toolUseId), toolUseResult: { taskId, timeoutMs: 600000, persistent },
});
const workflowLaunch = (taskId, toolUseId = `toolu_${taskId}`) => ({
  type: "user", ...toolResult(toolUseId), toolUseResult: { status: "async_launched", taskId, taskType: "local_workflow", workflowName: "review" },
});
const skillFork = (agentId, background, toolUseId = `toolu_${agentId}`) => ({
  type: "user", ...toolResult(toolUseId),
  toolUseResult: { success: true, commandName: "code-review", status: "forked", ...(background ? { background: true } : {}), agentId },
});
const taskStop = (taskId, taskType = "local_bash", toolUseId = `toolu_stop_${taskId}`) => ({
  type: "user", ...toolResult(toolUseId),
  toolUseResult: { message: `Successfully stopped task: ${taskId} (sleep 600)`, task_id: taskId, task_type: taskType, command: "sleep 600" },
});
const taskUpdate = (taskId) => ({
  type: "user", ...toolResult(`toolu_upd_${taskId}`), toolUseResult: { success: true, taskId, updatedFields: ["status"] },
});
const notification = (taskId, status = "completed", over = {}) => ({
  type: "user",
  message: { role: "user", content: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_x</tool-use-id>\n<status>${status}</status>\n</task-notification>` },
  origin: { kind: "task-notification", producer: "session-task" },
  ...over,
});
const attachmentNotification = (taskId, over = {}, attachmentOver = {}) => ({
  type: "attachment",
  attachment: {
    type: "queued_command",
    commandMode: "task-notification",
    origin: { kind: "task-notification", producer: "session-task" },
    prompt: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_x</tool-use-id>\n<status>completed</status>\n</task-notification>`,
    ...attachmentOver,
  },
  ...over,
});
const assistantText ={ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } };

test("a transcript with no background tasks has none open", () => {
  assert.deepEqual(openTasks(jsonl(assistantText, { type: "user", message: { role: "user", content: "hi" } })), []);
  assert.deepEqual(openTasks(""), []);
});

test("a launched agent with no notification is open", () => {
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), assistantText)), ["aaa"]);
});

test("a launched agent with a completion notification is closed", () => {
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), assistantText, notification("aaa"))), []);
});

test("a background Bash task is open until a notification of any terminal status", () => {
  assert.deepEqual(openTasks(jsonl(bashLaunch("bbb"))), ["bbb"]);
  for (const status of ["completed", "failed", "stopped", "killed"]) {
    assert.deepEqual(openTasks(jsonl(bashLaunch("bbb"), notification("bbb", status))), [], status);
  }
});

test("only the tasks without a notification stay open", () => {
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), bashLaunch("bbb"), notification("aaa"))), ["bbb"]);
});

test("a duplicated tool_result, the second with null toolUseResult, is one launch", () => {
  const dup = { ...agentLaunch("aaa"), toolUseResult: null };
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), dup)), ["aaa"]);
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), notification("aaa"), dup)), []);
});

test("a tool_result repeated with its toolUseResult does not re-open a finished task", () => {
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), notification("aaa"), agentLaunch("aaa"))), []);
});

test("sidechain records are ignored", () => {
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa", "t1", { isSidechain: true }), bashLaunch("bbb", "t2", { isSidechain: true }))), []);
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), notification("aaa", "completed", { isSidechain: true }))), ["aaa"]);
});

test("a SendMessage that resumes a finished agent re-opens it until its next notification", () => {
  const finished = [agentLaunch("aaa"), notification("aaa")];
  assert.deepEqual(openTasks(jsonl(...finished, resume("aaa", "t_sm"))), ["aaa"]);
  assert.deepEqual(openTasks(jsonl(...finished, resume("aaa", "t_sm"), notification("aaa"))), []);
});

test("a SendMessage that only queues to a running or unknown agent opens nothing new", () => {
  const queued = { type: "user", ...toolResult("t_q"), toolUseResult: { success: true, message: "Message queued", pin: { id: "aaa" } } };
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), notification("aaa"), queued)), []);
});

test("notification-looking text outside a task-notification record is not a completion", () => {
  const quoted = { type: "user", message: { role: "user", content: "<task-notification><task-id>aaa</task-id></task-notification>" } };
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), quoted)), ["aaa"]);
});

test("a notification delivered mid-turn as an attachment closes the task", () => {
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), assistantText, attachmentNotification("aaa"))), []);
});

test("an agent resumed by SendMessage is closed by a later attachment notification", () => {
  const records = [agentLaunch("aaa"), notification("aaa"), resume("aaa", "t_sm"), attachmentNotification("aaa")];
  assert.deepEqual(openTasks(jsonl(...records.slice(0, 3))), ["aaa"]);
  assert.deepEqual(openTasks(jsonl(...records)), []);
});

test("an attachment notification with a null origin still closes the task", () => {
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), attachmentNotification("aaa", {}, { origin: null }))), []);
});

test("a sidechain attachment notification does not close the task", () => {
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), attachmentNotification("aaa", { isSidechain: true }))), ["aaa"]);
});

test("a queue-operation record carrying the notification text is not a delivery", () => {
  const queued = { type: "queue-operation", operation: "enqueue", content: attachmentNotification("aaa").attachment.prompt };
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), queued)), ["aaa"]);
});

test("a Monitor launch is open until its notification", () => {
  assert.deepEqual(openTasks(jsonl(monitorLaunch("mmm"))), ["mmm"]);
  assert.deepEqual(openTasks(jsonl(monitorLaunch("mmm"), notification("mmm"))), []);
});

test("a Workflow launch is open until its notification", () => {
  assert.deepEqual(openTasks(jsonl(workflowLaunch("www"))), ["www"]);
  assert.deepEqual(openTasks(jsonl(workflowLaunch("www"), notification("www"))), []);
});

test("a background Skill fork is open until its notification", () => {
  assert.deepEqual(openTasks(jsonl(skillFork("sss", true))), ["sss"]);
  assert.deepEqual(openTasks(jsonl(skillFork("sss", true), notification("sss"))), []);
});

test("a foreground Skill fork returns inline and is not a launch", () => {
  assert.deepEqual(openTasks(jsonl(skillFork("sss", false))), []);
});

test("a TaskUpdate result carrying a taskId is not a launch", () => {
  assert.deepEqual(openTasks(jsonl(taskUpdate("1"))), []);
});

test("TaskStop closes a running task and a persistent monitor", () => {
  assert.deepEqual(openTasks(jsonl(bashLaunch("bbb"), taskStop("bbb"))), []);
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), taskStop("aaa", "local_agent"))), []);
  assert.deepEqual(openTasks(jsonl(monitorLaunch("mmm", true))), ["mmm"]);
  assert.deepEqual(openTasks(jsonl(monitorLaunch("mmm", true), taskStop("mmm", "monitor"))), []);
});

test("TaskStop closes only the task it names", () => {
  assert.deepEqual(openTasks(jsonl(bashLaunch("bbb"), bashLaunch("ccc"), taskStop("bbb"))), ["ccc"]);
});

test("a sidechain TaskStop does not close the task", () => {
  assert.deepEqual(openTasks(jsonl(bashLaunch("bbb"), { ...taskStop("bbb"), isSidechain: true })), ["bbb"]);
});

test("a SendMessage that resumes an agent after TaskStop re-opens it", () => {
  const stopped = [agentLaunch("aaa"), taskStop("aaa", "local_agent")];
  assert.deepEqual(openTasks(jsonl(...stopped)), []);
  assert.deepEqual(openTasks(jsonl(...stopped, resume("aaa", "t_sm"))), ["aaa"]);
});

const resumeStart = (type = "hook_success", over = {}) => ({
  type: "attachment", attachment: { type, hookEvent: "SessionStart", hookName: "SessionStart:resume" }, ...over,
});

test("launches before a resume SessionStart belong to a dead process and are ignored", () => {
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), bashLaunch("bbb"), resumeStart())), []);
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), resumeStart(), bashLaunch("bbb"))), ["bbb"]);
});

test("only the latest resume counts as the boundary", () => {
  assert.deepEqual(openTasks(jsonl(bashLaunch("bbb"), resumeStart(), bashLaunch("ccc"), resumeStart(), bashLaunch("ddd"))), ["ddd"]);
});

test("an agent resumed by SendMessage after a process resume is open again", () => {
  assert.deepEqual(openTasks(jsonl(agentLaunch("aaa"), notification("aaa"), resumeStart(), resume("aaa", "t_sm"))), ["aaa"]);
});

test("other SessionStart sources and a late async hook response are not a boundary", () => {
  const clear = { type: "attachment", attachment: { type: "hook_success", hookEvent: "SessionStart", hookName: "SessionStart:clear" } };
  assert.deepEqual(openTasks(jsonl(bashLaunch("bbb"), clear, resumeStart("async_hook_response"))), ["bbb"]);
});

test("malformed lines are skipped", () => {
  assert.deepEqual(openTasks(`${JSON.stringify(agentLaunch("aaa"))}\n{"backgroundTaskId": not json\n`), ["aaa"]);
});

function fixtureFile(text) {
  const path = join(mkdtempSync(join(tmpdir(), "engram-open-tasks-")), "t.jsonl");
  writeFileSync(path, text);
  return path;
}

test("hasOpenTasks reads a transcript file", () => {
  assert.equal(hasOpenTasks(fixtureFile(jsonl(agentLaunch("aaa")))), true);
  assert.equal(hasOpenTasks(fixtureFile(jsonl(agentLaunch("aaa"), notification("aaa")))), false);
});

test("hasOpenTasks: no path or no file means none launched; any other read failure fails safe as open", () => {
  assert.equal(hasOpenTasks(undefined), false);
  assert.equal(hasOpenTasks(join(tmpdir(), "engram-no-such-transcript.jsonl")), false);
  assert.equal(hasOpenTasks(tmpdir()), true);
});

test("openTaskIds tells open tasks, none, and unreadable apart", () => {
  assert.deepEqual(openTaskIds(fixtureFile(jsonl(agentLaunch("aaa")))), ["aaa"]);
  assert.deepEqual(openTaskIds(fixtureFile(jsonl(agentLaunch("aaa"), notification("aaa")))), []);
  assert.deepEqual(openTaskIds(undefined), []);
  assert.deepEqual(openTaskIds(join(tmpdir(), "engram-no-such-transcript.jsonl")), []);
  assert.equal(openTaskIds(tmpdir()), null);
});

test("idsMeanOpen: unreadable or non-empty means open", () => {
  assert.equal(idsMeanOpen(null), true);
  assert.equal(idsMeanOpen([]), false);
  assert.equal(idsMeanOpen(["a"]), true);
});
