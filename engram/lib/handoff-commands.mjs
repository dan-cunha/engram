import { importHandoffCommands } from "./torch-forward.mjs";

const { handoffCommands, configPrepareCommand } = await importHandoffCommands();

export const COMMANDS = [
  ...handoffCommands("engram"),
  ...(configPrepareCommand ? [configPrepareCommand("engram")] : []),
].sort((a, b) => a.order - b.order);

const namesOf = (command) => [command.name, ...(command.aliases ?? [])];

export const CMD_FLAGS = Object.fromEntries(COMMANDS.map((c) => [c.name, Object.keys(c.flags)]));

export const BOOL_FLAGS = new Set([
  "help",
  ...COMMANDS.flatMap((c) => Object.entries(c.flags).filter(([, kind]) => kind === "bool").map(([name]) => name)),
]);

export const USAGE = Object.fromEntries(COMMANDS.map((c) => [c.name, c.usage]));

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
