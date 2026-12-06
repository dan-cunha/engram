import { spawnSync } from "node:child_process";
import { notifyFromAnywhere, badgeFromAnywhere } from "./terminal-wave.mjs";

const OSASCRIPT_TIMEOUT_MS = 10_000;

export function notify(message) {
  if (notifyFromAnywhere(message) && badgeFromAnywhere()) return;
  const escaped = message.replace(/[\\"]/g, "\\$&");
  spawnSync("osascript", ["-e", `display notification "${escaped}" with title "chain"`], { stdio: "ignore", timeout: OSASCRIPT_TIMEOUT_MS });
}
