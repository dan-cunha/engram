import { openSync, readSync, closeSync, fstatSync } from "node:fs";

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

export function tailOfFile(path, tailBytes = 1 << 20) {
  const fd = openSync(path, "r");
  try {
    const { size } = fstatSync(fd);
    const start = Math.max(0, size - tailBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

export function lastContextTokensOfFile(path, tailBytes = 1 << 20) {
  return lastContextTokens(tailOfFile(path, tailBytes));
}
