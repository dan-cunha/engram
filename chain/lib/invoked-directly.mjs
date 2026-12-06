import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function invokedDirectly(moduleUrl) {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl)); } catch { return false; }
}
