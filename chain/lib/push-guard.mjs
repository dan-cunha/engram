import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { PARKED_HEADING } from "./wait-list.mjs";

const OPERATOR_CHARS = new Set([";", "&", "|", "\n", "(", ")", "`"]);
const PROTECTED_BRANCHES = new Set(["main", "master", "development"]);
const GIT_OPTIONS_TAKING_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--exec-path"]);
const FORBIDDEN_LONG_OPTIONS = ["--delete", "--mirror", "--prune", "--all"];
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const PUSH_OPTIONS_TAKING_VALUE = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const SHELL_COMMAND_FLAGS = /^-[A-Za-z]*c[A-Za-z]*$/;
const PLAIN_WRAPPERS = new Set(["command", "builtin", "exec", "nohup", "time", "setsid"]);
const WRAPPER_OPTIONS_TAKING_VALUE = {
  sudo: new Set(["-u", "-g", "-C", "-h", "-p", "-r", "-t", "-T", "-U", "-D", "-R", "--user", "--group", "--host", "--prompt", "--role", "--type", "--chdir", "--chroot"]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "-C", "--unset", "--chdir"]),
  nice: new Set(["-n", "--adjustment"]),
  ionice: new Set(["-c", "-n", "-p", "--class", "--classdata"]),
  stdbuf: new Set(["-i", "-o", "-e"]),
  timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
  xargs: new Set(["-n", "-I", "-L", "-P", "-s", "-d", "-E", "-a", "-l", "-i", "--max-args", "--max-procs", "--max-lines", "--delimiter", "--arg-file", "--replace", "--max-chars", "--eof"]),
};
const MAX_WRAPPER_DEPTH = 8;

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

const baseName = (token) => token?.split("/").pop();

function unwrap(tokens, viaXargs = false, depth = 0) {
  if (depth > MAX_WRAPPER_DEPTH) return [];
  let i = 0;
  while (i < tokens.length && ENV_ASSIGNMENT.test(tokens[i])) i++;
  const name = baseName(tokens[i]);
  if (!name) return [];
  const valueOptions = WRAPPER_OPTIONS_TAKING_VALUE[name];
  if (valueOptions || PLAIN_WRAPPERS.has(name)) {
    let j = i + 1;
    while (j < tokens.length) {
      const token = tokens[j];
      if (token === "--") {
        j++;
        break;
      }
      if (ENV_ASSIGNMENT.test(token)) j++;
      else if (token.startsWith("-")) j += valueOptions?.has(token) ? 2 : 1;
      else break;
    }
    if (name === "timeout") j++;
    return unwrap(tokens.slice(j), viaXargs || name === "xargs", depth + 1);
  }
  if (SHELLS.has(name)) {
    const flag = tokens.findIndex((token, index) => index > i && SHELL_COMMAND_FLAGS.test(token));
    if (flag === -1 || flag + 1 >= tokens.length) return [{ tokens: tokens.slice(i), viaXargs }];
    return shellSegments(tokens[flag + 1]).flatMap((segment) => unwrap(segment, viaXargs, depth + 1));
  }
  if (name === "eval") {
    return shellSegments(tokens.slice(i + 1).join(" ")).flatMap((segment) => unwrap(segment, viaXargs, depth + 1));
  }
  return [{ tokens: tokens.slice(i), viaXargs }];
}

function gitPush(tokens) {
  if (baseName(tokens[0]) !== "git") return null;
  let directory = null;
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token.startsWith("-")) return token === "push" ? { args: tokens.slice(i + 1), directory } : null;
    if (token === "-C") directory = tokens[i + 1];
    if (GIT_OPTIONS_TAKING_VALUE.has(token)) i++;
  }
  return null;
}

function isGhPrMerge(tokens) {
  if (baseName(tokens[0]) !== "gh") return false;
  const positionals = [];
  for (let i = 1; i < tokens.length && positionals.length < 2; i++) {
    const token = tokens[i];
    if (!token.startsWith("-")) positionals.push(token);
    else if (token === "-R" || token === "--repo") i++;
  }
  return positionals[0] === "pr" && positionals[1] === "merge";
}

function positionalArguments(args) {
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-")) positionals.push(arg);
    else if (PUSH_OPTIONS_TAKING_VALUE.has(arg)) i++;
  }
  return positionals;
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

function pushesCurrentBranch(args) {
  if (args.includes("--tags")) return false;
  const refspecs = positionalArguments(args).slice(1);
  return refspecs.length === 0 || refspecs.some((refspec) => refspec === "HEAD" || refspec === "@");
}

function defaultCurrentBranch(directory) {
  const result = spawnSync("git", ["-C", directory, "symbolic-ref", "--short", "-q", "HEAD"], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

function pushOffender({ args, directory }, viaXargs, cwd, currentBranch) {
  if (viaXargs) return "arguments supplied by xargs";
  const explicit = args.find(forbiddenArgument);
  if (explicit) return explicit;
  if (!pushesCurrentBranch(args)) return null;
  const branch = currentBranch(directory ? resolve(cwd, directory) : cwd);
  return PROTECTED_BRANCHES.has(branch) ? `no target branch while on ${branch}` : null;
}

const refusal = (what, offender) =>
  `chain: \`${what}\` refused${offender ? ` (${offender})` : ""}. A headless chain may push new commits only to its own feature branch: no force, no deletes, no merges, never main, master or development. Park anything else under "${PARKED_HEADING}" in your torch.`;

export function forbiddenPush(command, { cwd = process.cwd(), currentBranch = defaultCurrentBranch } = {}) {
  if (typeof command !== "string") return null;
  let directory = cwd;
  for (const segment of shellSegments(command)) {
    if (segment[0] === "cd" && segment[1]) directory = resolve(directory, segment[1]);
    for (const { tokens, viaXargs } of unwrap(segment)) {
      if (isGhPrMerge(tokens)) return refusal("gh pr merge");
      const push = gitPush(tokens);
      if (!push) continue;
      const offender = pushOffender(push, viaXargs, directory, currentBranch);
      if (offender) return refusal("git push", offender);
    }
  }
  return null;
}
