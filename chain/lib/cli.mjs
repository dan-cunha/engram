import { chainCommand } from "./chain-cli.mjs";
import { CHAIN_SUBCOMMANDS, CHAIN_FLAGS } from "./chain-flags.mjs";
import { chainCommands } from "./commands/chain.mjs";
import { runAutotorchCommand, AUTOTORCH_CLI_USAGE } from "./autotorch-cli.mjs";

const CWD = process.env.ENGRAM_SERVER_CWD || process.cwd();
delete process.env.ENGRAM_SERVER_CWD;

const [{ usage: ENGRAM_CHAIN_USAGE }] = chainCommands;
const CHAIN_USAGE = ENGRAM_CHAIN_USAGE.replace(/^( {2})engram chain /gm, "$1chain ");
const USAGE = `usage: chain <command>

commands:
  help    show this message
${ENGRAM_CHAIN_USAGE.replace(/^( {2})engram chain /gm, "$1")}
${Object.values(AUTOTORCH_CLI_USAGE).map((line) => line.replace(/^( {2})chain /, "$1")).join("\n")}
`;

const BOOL_FLAGS = new Set(["help", "json", ...Object.values(CHAIN_SUBCOMMANDS).flatMap((table) => Object.entries(table).filter(([, kind]) => kind === "bool").map(([name]) => name))]);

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

async function main(argv) {
  const prog = process.env.CHAIN_PROG;
  delete process.env.CHAIN_PROG;
  if (prog) {
    const { flags, pos } = parseArgs(argv);
    process.exitCode = await chainCommand(pos[0], flags, pos.slice(1), CWD, prog);
    return;
  }
  const [command, ...rest] = argv;
  if (command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return;
  }
  if (Object.hasOwn(AUTOTORCH_CLI_USAGE, command ?? "")) {
    const { flags, pos } = parseArgs(rest);
    if (flags.help === true || rest.includes("-h")) {
      console.log(AUTOTORCH_CLI_USAGE[command]);
      return;
    }
    const unknown = Object.keys(flags).filter((k) => k !== "json");
    if (unknown.length) {
      process.stderr.write(`chain ${command}: unknown flag${unknown.length > 1 ? "s" : ""} ${unknown.map((k) => `--${k}`).join(", ")}\ntakes: --json\n\n${AUTOTORCH_CLI_USAGE[command]}\n`);
      process.exitCode = 1;
      return;
    }
    process.exitCode = runAutotorchCommand(command, flags, pos, CWD, AUTOTORCH_CLI_USAGE[command]);
    return;
  }
  if (command === undefined || !Object.hasOwn(CHAIN_FLAGS, command)) {
    process.stderr.write((command === undefined ? "" : `chain: unknown command ${command}\n\n`) + USAGE);
    process.exitCode = 1;
    return;
  }
  const { flags, pos } = parseArgs(rest);
  if (flags.help === true || rest.includes("-h")) {
    console.log(CHAIN_USAGE);
    return;
  }
  process.exitCode = await chainCommand(command, flags, pos, CWD, "chain");
}

await main(process.argv.slice(2));
