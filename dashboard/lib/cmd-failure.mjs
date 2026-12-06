// Turns a failed provider/starter/action command into the one line a card shows plus the full stderr behind it.
const ERROR_LINE = /^(?:\w*(?:Error|Exception)(?: \[[\w.]+\])?:|Uncaught)/;
const NOISE = /^(?:Node\.js v|\s+at )/;
const SUMMARY_MAX = 300;
const DETAIL_MAX = 32768;

const clip = (s) => (s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s);

export function summarizeStderr(stderr, skip = null) {
  const lines = String(stderr || "").split("\n").filter((l) => l.trim() && !NOISE.test(l) && !(skip && skip.test(l.trim()))).map((l) => l.trim());
  return lines.find((l) => ERROR_LINE.test(l)) || lines[0] || "";
}

function describeExit(err) {
  if (typeof err?.code === "string") return String(err.message || "").split("\n")[0] || err.code;
  if (typeof err?.code === "number") return `exited with code ${err.code}`;
  if (err?.signal) return `killed by ${err.signal}`;
  return String(err?.message || "").split("\n")[0] || "command failed";
}

export function commandFailure({ stderr, stdoutTail = "", err, skip = null }) {
  const error = clip(summarizeStderr(stderr, skip) || stdoutTail || describeExit(err));
  let detail = String(stderr || "").trim();
  if (detail.length > DETAIL_MAX) detail = `${detail.slice(0, DETAIL_MAX)}\n… (${detail.length - DETAIL_MAX} more characters)`;
  return detail && detail !== error ? { error, detail } : { error };
}
