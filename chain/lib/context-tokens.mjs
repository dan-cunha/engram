import { openSync, readSync, closeSync, fstatSync, statSync } from "node:fs";

export function lastContextTokens(transcript) {
  const lines = transcript.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    let rec;
    try { rec = JSON.parse(lines[i]); } catch { continue; }
    if (rec.type !== "assistant" || rec.isSidechain || rec.message?.model === "<synthetic>") continue;
    const u = rec.message?.usage;
    if (!u) continue;
    const tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    if (tokens > 0) return tokens;
  }
  return null;
}

const TAIL_BYTES = 1 << 20;
const WIDEN_FACTOR = 8;

export function tailOfFile(path, tailBytes = TAIL_BYTES) {
  const fd = openSync(path, "r");
  try {
    const { size } = fstatSync(fd);
    const start = Math.max(0, size - tailBytes);
    const readFrom = Math.max(0, start - 1);
    const buf = Buffer.alloc(size - readFrom);
    const bytesRead = readSync(fd, buf, 0, buf.length, readFrom);
    const bytes = buf.subarray(0, bytesRead);
    if (start === 0) return bytes.toString("utf8");
    const firstLineStart = bytes[0] === 0x0a ? 1 : bytes.indexOf(0x0a) + 1;
    return firstLineStart === 0 ? "" : bytes.subarray(firstLineStart).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

export function lastContextTokensOfFile(path, tailBytes = TAIL_BYTES) {
  const { size } = statSync(path);
  for (let window = tailBytes; ; window *= WIDEN_FACTOR) {
    const tokens = lastContextTokens(tailOfFile(path, window));
    if (tokens !== null || window >= size) return tokens;
  }
}
