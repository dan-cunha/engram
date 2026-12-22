import { PREPARE_DEFAULTS } from "./prepare-config.mjs";

export const handoffCommands = (prog) => [
  {
    name: "resume", order: 13,
    flags: { json: "bool", "stash-dir": "value" },
    guard: { writeWithArgument: true },
    usage: `  ${prog} resume [slug]              list stashed torches, or inject + pop <slug> (a unique substring works; an ambiguous one is refused)
      --json   with <slug>: pop it and print {ok, name, title, body} as one JSON line instead of injecting (exit 1 and {ok:false, error} if nothing matched)
      --stash-dir <path>   pop from that stash directory instead of this repo's`,
  },
  {
    name: "fit", order: 14,
    flags: { max: "value", "max-lines": "value", json: "bool" },
    usage: `  ${prog} fit [--max n] [--max-lines n] <body>   measure a torch against prepare.max_torch_chars (default ${PREPARE_DEFAULTS.max_torch_chars}) and prepare.max_torch_lines non-blank lines (default ${PREPARE_DEFAULTS.max_torch_lines}); stdin ok; exit 1 = over either
      --json   print {ok, n, cap, lines, lineCap, charsOver, linesOver, over} as one JSON line (exit codes unchanged; an empty body measures 0; a bad --max is {ok:false, error})`,
  },
  {
    name: "torch", order: 15,
    flags: { draft: "bool", pend: "bool", auto: "bool", recap: "value", session: "value", max: "value" },
    usage: `  ${prog} torch --draft [--session <id>] [--max n]   the deterministic half of a torch — stdout = skeleton, stderr = provenance + verbatim plan headings + remaining char budget
      derives Where (repo@branch, issue and review lines from tracker.command, test cmd actually run, key paths) from git + this session's transcript; leaves Next/Traps to the model
      --session picks a transcript by id/prefix (default: newest for this cwd); exit 1 = the deterministic half alone is over cap
  ${prog} torch --pend               read a torch from stdin and park it for the next /clear in this terminal pane (one-time, 60 min)
      --auto lets the torch-autoclear Stop hook type /clear and go for you (Wave only)
      --recap "<text>" a short summary of the ending session, shown to the user (not the model) after /clear`,
  },
  {
    name: "stash", order: 16,
    flags: { yes: "bool", title: "value", name: "value", all: "bool", apply: "bool", blocked: "bool", max: "value", "max-lines": "value", json: "bool", prune: "bool", "stash-dir": "value", run: "value", kind: "value" },
    guard: { writeUnlessSubcommand: ["ls", "rename"] },
    usage: `  ${prog} stash --yes <body>         stash a torch to disk — fires only on the word "stash"; requires --yes (--title/--name optional)
      --max n   torch-size cap for this stash (default prepare.max_torch_chars, ${PREPARE_DEFAULTS.max_torch_chars})
      --max-lines n   non-blank line cap for this stash (default prepare.max_torch_lines, ${PREPARE_DEFAULTS.max_torch_lines})
      --run <key> --kind <kind>   record the chain run and kind the stash belongs to
      --json   print {ok, path, name, title} as one JSON line (failures print {ok:false, error}, exit 1)
  ${prog} stash ls [--all] [--json] [--prune] [--stash-dir <path>]   list stashed torches (this repo, or --all across repos); --json prints every stash with its body (--all: one row per saved torch, with its project)
      --prune   accepted and ignored; saved torches have no index to prune
  ${prog} stash rename <slug> <title> [--json] [--stash-dir <path>]   retitle a stashed torch (--title <text> in place of the positional title; --json prints {ok, name, title})
  ${prog} stash prune [--apply]      delete finished chain-done stashes (open and blocked threads stay)
  ${prog} stash prune --blocked [--apply]   move chain-blocked stashes to <config>/torch/retired/<project folder name>-<path hash>/ when the tracker.command tracker reports every ref in ## Where settled (dry-run default; unknown, nothing named, or a malformed reply = keep; refuses while stash.blocked_retire_* config keys remain)`,
  },
];

export const draftPendCommands = (prog) => [
  {
    name: "draft", order: 17,
    flags: { session: "value", max: "value" },
    usage: `  ${prog} draft [--session <id>] [--max n]   the deterministic half of a torch — stdout = skeleton, stderr = provenance + verbatim plan headings + remaining char budget
      --session picks a transcript by id/prefix (default: newest for this cwd); exit 1 = the deterministic half alone is over cap`,
  },
  {
    name: "pend", order: 18,
    flags: { auto: "bool", recap: "value" },
    usage: `  ${prog} pend                      read a torch from stdin and park it for the next /clear in this terminal pane (one-time, 60 min)
      --auto lets the torch-autoclear Stop hook type /clear and go for you (Wave only)
      --recap "<text>" a short summary of the ending session, shown to the user (not the model) after /clear`,
  },
];

export const configPrepareCommand = (prog) => ({
  name: "config", order: 21,
  flags: { json: "bool" },
  usage: `  ${prog} config prepare --json   the prepare config section, defaults and the global and project config layers merged, as JSON`,
});
