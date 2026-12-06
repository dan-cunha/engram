import { dashboardCommands } from "./dashboard.mjs";
import { importHandoffCommands } from "../torch-forward.mjs";
import { importChainApi } from "../chain-forward.mjs";
import { autotorchCommands } from "./autotorch.mjs";

const { handoffCommands } = await importHandoffCommands();
const { chainCommands } = await importChainApi();

const GLOBAL_BOOL_FLAGS = ["help"];

export const COMMANDS = [...dashboardCommands, ...handoffCommands("engram"), ...autotorchCommands, ...chainCommands]
  .sort((a, b) => a.order - b.order);

const unique = (names) => [...new Set(names)];
const namesOf = (command) => [command.name, ...(command.aliases ?? [])];

const declaresFlags = (command) => Boolean(command.subcommands || command.flags);
const flagTables = (command) => command.subcommands ? Object.values(command.subcommands).map((s) => s.flags) : [command.flags];
const flagNames = (command) => unique(flagTables(command).flatMap((table) => Object.keys(table)));

export const CMD_FLAGS = Object.fromEntries(COMMANDS.filter(declaresFlags).map((c) => [c.name, flagNames(c)]));

export const SUBCOMMAND_FLAGS = Object.fromEntries(COMMANDS.filter((c) => c.subcommands).map((c) => [
  c.name,
  Object.fromEntries(Object.entries(c.subcommands).map(([sub, { flags }]) => [sub, Object.keys(flags)])),
]));

export const BOOL_FLAGS = new Set([
  ...GLOBAL_BOOL_FLAGS,
  ...COMMANDS.filter(declaresFlags).flatMap((c) => flagTables(c).flatMap((table) => Object.entries(table).filter(([, kind]) => kind === "bool").map(([name]) => name))),
]);

export const USAGE = Object.fromEntries(COMMANDS.map((c) => [c.name, c.usage]));

export const CMD_ALIASES = Object.fromEntries(COMMANDS.flatMap((c) => (c.aliases ?? []).map((alias) => [alias, c.name])));

const escapeRegExp = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const startsWithWord = (token, word) => new RegExp(`^${escapeRegExp(word)}(?!\\w)`).test(token);
const unquoted = (token) => token.replace(/^["']|["']$/g, "");
const isArgument = (token) => {
  const bare = unquoted(token);
  return !bare.startsWith("--") && bare !== "-h";
};

export function commandWritesStore([name, ...rest] = []) {
  if (name === undefined) return false;
  const guard = COMMANDS.find((c) => namesOf(c).some((n) => startsWithWord(name, n)))?.guard;
  if (!guard) return false;
  if (guard === "write") return true;
  if (guard.writeWithArgument) return rest.some(isArgument);
  if (guard.writeUnlessSubcommand) return !(rest[0] !== undefined && guard.writeUnlessSubcommand.some((sub) => startsWithWord(rest[0], sub)));
  return false;
}
