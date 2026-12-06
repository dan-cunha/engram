import { CMD_FLAGS, BOOL_FLAGS, USAGE } from "./handoff-commands.mjs";
import { forwardToTorch } from "./torch-forward.mjs";

const CWD = process.env.ENGRAM_SERVER_CWD || process.cwd();
delete process.env.ENGRAM_SERVER_CWD;

// Valueless flags must not consume the following token (else a positional body
// gets eaten, e.g. `stash --yes "body"`).
function parseArgs(argv) {
  const flags = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2);
      if (BOOL_FLAGS.has(key)) { flags[key] = true; continue; }
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) { flags[key] = next; i++; }
      else flags[key] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}

// parseArgs accepts any `--key`, so a flag a command does not read used to be
// absorbed in silence and resurface as a downstream "no body" or a no-op — which
// reads as a broken command rather than a typo. Checked against the registry's
// per-command flags before dispatch so the wrong name is named.
function unknownFlagError(cmd, flags) {
  const known = CMD_FLAGS[cmd];
  if (!known) return null;
  const bad = Object.keys(flags).filter((k) => k !== "help" && !known.includes(k));
  if (!bad.length) return null;
  return `engram ${cmd}: unknown flag${bad.length > 1 ? "s" : ""} ${bad.map((b) => `--${b}`).join(", ")}\n`
    + `${cmd} takes: ${known.map((k) => `--${k}`).join(" ")}\n`
    + `\n${USAGE[cmd]}`;
}

function forward(argv) {
  process.exitCode = forwardToTorch(argv, { cwd: CWD });
}

function cmdConfig(flags, pos, argv) {
  if (flags.json === true && pos[0] === "prepare") return forward(argv);
  console.error(USAGE.config);
  process.exitCode = 1;
}

const HELP = `engram — the torch commands under engram's name, forwarded to the torch CLI\n\n${Object.values(USAGE).join("\n")}`;

const HANDLERS = {
  resume: (flags, pos, argv) => forward(argv),
  fit: (flags, pos, argv) => forward(argv),
  torch: (flags, pos, argv) => forward(argv),
  stash: (flags, pos, argv) => forward(argv),
  ...(USAGE.config ? { config: cmdConfig } : {}),
};

export function main(argv) {
  const [cmd, ...rest] = argv;
  const { flags, pos } = parseArgs(rest);

  // `-h` never reaches parseArgs (single dash), so it would land in pos and be
  // taken for a positional body. Both spellings answer before anything is read.
  if (USAGE[cmd] && (flags.help === true || rest.includes("-h"))) {
    console.log(USAGE[cmd]);
    return;
  }
  const flagErr = unknownFlagError(cmd, flags);
  if (flagErr) { console.error(flagErr); process.exit(1); }

  if (Object.hasOwn(HANDLERS, cmd)) return HANDLERS[cmd](flags, pos, argv);
  switch (cmd) {
    case undefined: case "help": case "--help": case "-h": return console.log(HELP);
    default: console.error(`unknown command: ${cmd}\n`); console.log(HELP); process.exit(1);
  }
}

main(process.argv.slice(2));
