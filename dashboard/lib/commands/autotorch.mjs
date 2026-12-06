export const autotorchCommands = [
  {
    name: "config", order: 21,
    flags: { json: "bool" },
    usage: `  dashboard config <prepare|autofire> --json   that config section, defaults and the global and project layers merged, as JSON (prepare: read from torch's config.json files, <config>/torch/ and .torch/, with an engram config.json standing in for a prepare section the torch file lacks; autofire: engram's config.json, and a blank user_name falls back to the default)`,
  },
  {
    name: "autotorch-state", order: 22,
    flags: { json: "bool" },
    usage: `  dashboard autotorch-state --json <pane-key>...   the auto-torch state of each pane key, as one JSON object keyed by pane key (a pane with no state file reads as fresh)`,
  },
  {
    name: "autotorch-root", order: 23,
    flags: { json: "bool" },
    usage: `  dashboard autotorch-root --json      where auto-torch runs live, as {"root"}`,
  },
];
