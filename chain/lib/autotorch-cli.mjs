import { autofireSection } from "./autotorch.mjs";
import { statePathForKey, readState } from "./autotorch-state.mjs";
import { autotorchRoot } from "./autotorch-layout.mjs";

export function runAutotorchCommand(command, flags, pos, cwd, usage) {
  const printJson = (value) => { console.log(JSON.stringify(value)); return 0; };
  const refuse = () => { console.error(usage); return 1; };
  if (flags.json !== true) return refuse();
  if (command === "autotorch-state") return printJson(Object.fromEntries(pos.map((key) => [key, readState(statePathForKey(key))])));
  if (command === "autotorch-root") return printJson({ root: autotorchRoot() });
  if (command === "config" && pos[0] === "autofire") return printJson(autofireSection(cwd));
  return refuse();
}

export const AUTOTORCH_CLI_USAGE = {
  config: "  chain config autofire --json   the autofire config section, defaults and the global and project layers merged, as JSON (a blank user_name falls back to the default)",
  "autotorch-state": "  chain autotorch-state --json <pane-key>...   the auto-torch state of each pane key, as one JSON object keyed by pane key (a pane with no state file reads as fresh)",
  "autotorch-root": "  chain autotorch-root --json   where auto-torch runs live, as {\"root\"}",
};
