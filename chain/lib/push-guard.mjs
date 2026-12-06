import { PARKED_HEADING } from "./wait-list.mjs";

const OPERATOR_CHARS = new Set([";", "&", "|", "\n", "(", ")", "`"]);
const PROTECTED_BRANCHES = new Set(["main", "master", "development"]);
const GIT_OPTIONS_TAKING_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--exec-path"]);
const FORBIDDEN_LONG_OPTIONS = ["--delete", "--mirror", "--prune", "--all"];
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

export function shellSegments(command) {
  const segments = [];
  let tokens = [];
  let word = "";
  let inWord = false;
  let quote = null;
  const endWord = () => {
    if (inWord) tokens.push(word);
    word = "";
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (tokens.length) segments.push(tokens);
    tokens = [];
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
    } else if (ch === "\\" && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (OPERATOR_CHARS.has(ch)) {
      endSegment();
    } else if (/\s/.test(ch)) {
      endWord();
    } else {
      word += ch;
      inWord = true;
    }
  }
  endSegment();
  return segments;
}

function pushArguments(tokens) {
  let i = 0;
  while (i < tokens.length && ENV_ASSIGNMENT.test(tokens[i])) i++;
  if (tokens[i]?.split("/").pop() !== "git") return null;
  for (i++; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token.startsWith("-")) return token === "push" ? tokens.slice(i + 1) : null;
    if (GIT_OPTIONS_TAKING_VALUE.has(token)) i++;
  }
  return null;
}

function forbiddenArgument(arg) {
  if (arg.startsWith("--")) {
    return arg.startsWith("--force") || FORBIDDEN_LONG_OPTIONS.some((option) => arg === option || arg.startsWith(`${option}=`));
  }
  if (arg.startsWith("-")) return /[fd]/.test(arg.slice(1));
  if (arg.startsWith("+") || arg.startsWith(":")) return true;
  const destination = arg.includes(":") ? arg.slice(arg.indexOf(":") + 1) : arg;
  return PROTECTED_BRANCHES.has(destination.replace(/^refs\/heads\//, ""));
}

export function forbiddenPush(command) {
  if (typeof command !== "string") return null;
  for (const tokens of shellSegments(command)) {
    const args = pushArguments(tokens);
    if (!args) continue;
    const offender = args.find(forbiddenArgument);
    if (offender) {
      return `chain: \`git push\` refused (${offender}). A headless chain may push new commits only to its own feature branch: no force, no deletes, never main, master or development. Park anything else under "${PARKED_HEADING}" in your torch.`;
    }
  }
  return null;
}
