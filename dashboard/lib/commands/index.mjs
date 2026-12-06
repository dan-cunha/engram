import { dashboardCommands } from "./dashboard.mjs";
import { importHandoffCommands } from "../torch-forward.mjs";
import { importChainApi } from "../chain-forward.mjs";
import { autotorchCommands } from "./autotorch.mjs";

const { handoffCommands } = await importHandoffCommands();
const { chainCommands } = await importChainApi();

const GLOBAL_BOOL_FLAGS = ["help"];

const dashboardChainCommands = chainCommands.map((c) => ({ ...c, usage: c.usage.replace(/^( {2})engram chain /gm, "$1dashboard chain ") }));

export const COMMANDS = [...dashboardCommands, ...handoffCommands("dashboard"), ...autotorchCommands, ...dashboardChainCommands]
  .sort((a, b) => a.order - b.order);

const unique = (names) => [...new Set(names)];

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
