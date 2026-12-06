import { spawnSync } from "node:child_process";

const WSH_TIMEOUT_MS = 10_000;
const OSASCRIPT_TIMEOUT_MS = 10_000;

function wsh(args) {
  const result = spawnSync("wsh", args, { stdio: "ignore", timeout: WSH_TIMEOUT_MS });
  return !result.error && result.status === 0;
}

export function notify(message, title = "chain") {
  if (wsh(["notify", message]) && wsh(["badge"])) return;
  const escaped = message.replace(/[\\"]/g, "\\$&");
  spawnSync("osascript", ["-e", `display notification "${escaped}" with title "${title}"`], { stdio: "ignore", timeout: OSASCRIPT_TIMEOUT_MS });
}
