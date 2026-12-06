import { openSync, readSync, closeSync, fstatSync } from "node:fs";

export const TAIL_BYTES = 1 << 20;

export function tailOfFile(path, tailBytes = TAIL_BYTES) {
  const fd = openSync(path, "r");
  try {
    const { size } = fstatSync(fd);
    const start = Math.max(0, size - tailBytes);
    const readFrom = Math.max(0, start - 1);
    const buf = Buffer.alloc(size - readFrom);
    readSync(fd, buf, 0, buf.length, readFrom);
    if (start === 0) return buf.toString("utf8");
    const firstLineStart = buf[0] === 0x0a ? 1 : buf.indexOf(0x0a) + 1;
    return firstLineStart === 0 ? "" : buf.subarray(firstLineStart).toString("utf8");
  } finally {
    closeSync(fd);
  }
}
