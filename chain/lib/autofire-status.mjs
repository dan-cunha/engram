const SKIP_LINES = { "wave-check-failed": "auto-torch skipped: Wave check failed" };
const BLOCK_LINES = { "wave-check-failed": "auto-torch: Wave check failed; the held Next could not auto-fire and is handed to this turn to close on" };

// What the hook did with this Stop, read off decide()'s explicit facts: a status line for the chat (or null) and a short label for the log (null when decide never ran).
// `endLine` is the notice endArmedRun actually sent (or null); `noticeDue` is whether a returned notice is one the user has not been told yet.
export function stopOutcome({ result, endLine = null, noticeDue = false }) {
  const { verdict, end, skipped, skip, blockedBy, hold, notice, noticeKind } = result;
  if (skipped) return { decision: null, line: null };
  if (end) return { decision: `end:${end}`, line: endLine };
  if (skip) return { decision: `skip:${skip}`, line: SKIP_LINES[skip] };
  if (verdict) return blockedBy ? { decision: `block:${blockedBy}`, line: BLOCK_LINES[blockedBy] } : { decision: "block", line: null };
  const line = notice && noticeDue ? notice : null;
  if (noticeKind === "drop") return { decision: "drop:cap", line };
  if (hold) return { decision: "hold", line };
  return { decision: "idle", line: null };
}

export function withStatusLine(verdict, line) {
  return line ? { ...verdict, systemMessage: line } : verdict;
}
