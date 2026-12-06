#!/usr/bin/env node
// engram store-write guard — a PreToolUse hook that intercepts any attempt by the
// supported tool calls to write the engram store, and escalates them to a user
// gate. Records are saved through the engram:capture skill's save.mjs after the
// user's yes; that one exact invocation passes, a direct write to a record file
// or INDEX.md asks. The model may READ the store freely (Read/Grep) — this
// guards only WRITES (record create/mutate). Rationale: engram's
// "never auto-written" promise can't live in the CLI alone (a model can Write/Edit
// a record file via Bash), and under bypass-permissions the permission rules may
// not bind. This is a best-effort guard, not a sandbox;
// explicit conversational authorization is required even when the hook is absent.
//
// DECISION: "ask" escalates the write to an inline approval prompt (the user clicks
// yes/no — no terminal, no copy-paste). Confirmed honored even under bypass-
// permissions. "deny" would hard-block instead. A single constant so the verdict can
// be flipped without touching the logic.
//
// Never throws into the tool flow: on any internal error — including the command
// registry failing to load or derive — it returns "ask" (never a silent allow,
// never a hard block). The registry is therefore imported inside the try below.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, join, sep, dirname, basename, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const DECISION = "ask";   // "ask" (inline gate) | "deny" (hard block)
const REASON =
  "engram store write — approve to persist to memory. The model does not write memory autonomously; this is your explicit gate.";
const STORE_PATH_REASON =
  "engram store write — a file inside the engram store (config, pending marker or history), not a memory record. This is your explicit gate.";
const UNKNOWN_STORE_PATH_REASON =
  "engram store write — this command may change files inside the engram store (records, config, pending marker, history or stash) and the guard cannot tell which. This is your explicit gate.";
const STASH_COMMAND_REASON =
  "torch stash write — `stash` saves a handoff and `resume <slug>` consumes one. This does not write a memory record; approve to run it.";
const UNCLASSIFIED_COMMAND_REASON =
  "The torch command list failed to load, so this engram/torch command cannot be checked for writes. Approve only if it does not save or consume a stash.";
const STASH_PATH_REASON =
  "torch stash write — a handoff file inside the engram store's stash directory, not a memory record. Approve to make this edit.";
const RECORD_REASON =
  "engram memory records are saved through the engram:capture skill after the user's yes. This is a direct write to a record file or INDEX.md — approve it only if you want this edit made outside that skill.";
const CHAIN_REASON = "Headless chains do not write memory. The capture skill's save.mjs is not available inside a chain run.";
const SAVE_SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "skills", "capture", "save.mjs");

function readEvent() {
  try { return JSON.parse(readFileSync(0, "utf8") || "{}"); } catch { return {}; }
}

function globalStore() {
  return resolve((process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")), "engram");
}

// A path is store-protected if it's inside any project store (`…/.engram/…`) or
// inside the global store (`~/.claude/engram`).
function isStorePath(p, cwd = process.cwd()) {
  if (!p) return false;
  const n = resolve(cwd, String(p).replace(/^~(?=\/)/, homedir()));
  if (/\/\.engram(\/|$)/.test(n)) return true;
  const gs = globalStore();
  return n === gs || n.startsWith(gs + sep);
}

// Bash write-vectors: an engram, dashboard or torch invocation the command registry marks as a store
// write, or a redirect/copy/edit into a store path. Read invocations (bare
// resume/`stash ls`) and plain reads (cat/grep) pass through.
//
// Whether an invocation writes is decided once, by the registry's commandWritesStore;
// the Bash and exec paths differ only in how they find invocations. Bash finds them
// at command position (string start or just after a shell separator: newline ; && ||
// | & subshell/substitution `(` backtick, past wrappers and the binary's path), so a
// bare MENTION of the token — a quoted commit message, an echo/grep argument —
// doesn't trip the gate. The exec tools carry code whose strings hold the commands,
// so any `engram <args>`, `dashboard <args>` or `torch <args>` in the code counts, except inside a comment.
const INVOCATION_TOKEN = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
const STORE_BINARY = /^["']?(?:\S*\/)?(engram|dashboard|torch)["']?$/;
const DASHBOARD_STORE_ALIASES = ["stash", "resume"];
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const REDIRECTION = /^\d*[<>]/;
const REDIRECTION_OPERATOR = /^\d*[<>]+$/;
const WRAPPER_OPTIONS_WITH_VALUE = new Map([
  ["sudo", ["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U", "-r", "-t",
    "--user", "--group", "--host", "--prompt", "--close-from", "--chdir", "--chroot", "--command-timeout", "--other-user", "--role", "--type"]],
  ["env", ["-u", "-C", "-S", "-P", "--unset", "--chdir", "--split-string"]],
  ["time", ["-f", "-o", "--format", "--output"]],
  ["command", []],
  ["nohup", []],
]);
let commandWritesStore, knownCommandNames, handoffUnloadable;

function* tokensOf(text) {
  for (const [token] of text.matchAll(INVOCATION_TOKEN)) {
    if (token.startsWith("#")) return;
    yield token;
  }
}

function withoutRedirections(tokens) {
  const kept = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!REDIRECTION.test(tokens[i])) kept.push(tokens[i]);
    else if (REDIRECTION_OPERATOR.test(tokens[i])) i++;
  }
  return kept;
}

function* commandSegments(cmd) {
  for (const line of cmd.split(/[\n;&|]/)) {
    yield line;
    for (const opener of line.matchAll(/[(`]/g)) yield line.slice(opener.index + 1);
  }
}

function engramArguments(segment) {
  const stream = tokensOf(segment);
  const tokens = [];
  const at = (i) => {
    while (tokens.length <= i) {
      const next = stream.next();
      if (next.done) break;
      tokens.push(next.value);
    }
    return tokens[i];
  };
  let i = 0;
  while (at(i) !== undefined) {
    const valueOptions = WRAPPER_OPTIONS_WITH_VALUE.get(tokens[i]);
    if (ASSIGNMENT.test(tokens[i])) { i++; continue; }
    if (!valueOptions) break;
    i++;
    while (at(i)?.startsWith("-")) i += valueOptions.includes(tokens[i]) ? 2 : 1;
  }
  const binary = STORE_BINARY.exec(at(i) ?? "")?.[1];
  if (!binary) return null;
  for (const token of stream) tokens.push(token);
  return { binary, args: withoutRedirections(tokens.slice(i + 1)) };
}

const isKnownCommand = (token) => knownCommandNames.some((name) => new RegExp(`^${esc(name)}(?!\\w)`).test(token.replace(/^["']/, "")));

const couldWriteWhenUnclassified = (binary, command) =>
  binary === "dashboard" ? DASHBOARD_STORE_ALIASES.some((alias) => new RegExp(`^${alias}(?!\\w)`).test(command)) : !isKnownCommand(command);

function invocationReason(binary, args) {
  if (commandWritesStore(args)) return STASH_COMMAND_REASON;
  if (handoffUnloadable && args.length > 0 && couldWriteWhenUnclassified(binary, args[0].replace(/^["']/, ""))) return UNCLASSIFIED_COMMAND_REASON;
  return null;
}

function bashInvocationReason(cmd) {
  for (const segment of commandSegments(cmd)) {
    const invocation = engramArguments(segment);
    const reason = invocation && invocationReason(invocation.binary, invocation.args);
    if (reason) return reason;
  }
  return null;
}

const EXEC_CODE_UNIT = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|("|'|`)((?:\\[\s\S]|(?!\1)[^\\])*)\1|\b(engram|dashboard|torch)\s+([^;|&\n]*)/g;
const EXEC_INVOCATION = /\b(engram|dashboard|torch)\s+([^;|&\n]*)/g;

function* execInvocationArguments(code) {
  for (const [, , literal, bareBinary, bareArguments] of code.matchAll(EXEC_CODE_UNIT)) {
    if (bareArguments !== undefined) yield [bareBinary, bareArguments];
    else if (literal !== undefined) {
      for (const [, binary, literalArguments] of literal.replace(/\\(["'`])/g, "$1").matchAll(EXEC_INVOCATION)) yield [binary, literalArguments];
    }
  }
}

function execInvocationReason(code) {
  for (const [binary, args] of execInvocationArguments(code)) {
    const reason = invocationReason(binary, withoutRedirections([...tokensOf(args)]));
    if (reason) return reason;
  }
  return null;
}

const EXEC_STORE_WRITE = /(?:^|\s)(?:cp|mv|rm|mkdir|dd|tee|truncate|install|sed\s+-i)\b|(?:^|\s)>>?|\b(?:rm|python3?|node|ruby|perl)\b/;

// A quoted heredoc body is DATA, not commands — the shell never expands or runs
// it. Torch bodies get piped in that way (`engram fit <<'TORCH' … TORCH`) and
// routinely name `.engram/…`, contain a `>`, or quote an `engram stash` line, all
// of which would otherwise read as a write and gate a pure measurement. Strip
// the body before scanning. The opening `engram stash --yes <<'EOF'` sits
// outside the stripped region, so its gate is untouched. A body fed to an
// interpreter is a script, not data, so it stays.
const SCRIPT_WRITE = /\b(write_text|write_bytes|writeFile(?:Sync)?|appendFile(?:Sync)?|unlink|rmtree|remove|mkdir|makedirs)\b|\bopen\([^\n]*[\x22\x27][wax][+b]?[\x22\x27]/;
const HEREDOC_QUOTED = [
  /<<-?\s*'([A-Za-z_]\w*)'[\s\S]*?^\s*\1\s*$/gm,
  /<<-?\s*"([A-Za-z_]\w*)"[\s\S]*?^\s*\1\s*$/gm,
];
const INTERPRETER_LINE = /\b(?:python[\d.]*|node(?:js)?|ruby|perl|deno|bun|tsx|ts-node|php|sh|bash|zsh)\b/;
const PATH_END = "(?=$|[\\s/\x22\x27`;|&<>)*?[{},])";
const PROJECT_STORE_MENTION = new RegExp("(?:^|[\\s/\x22\x27>={,:(])\\.engram" + PATH_END);
const HOME_STORE_MENTION = new RegExp("(?:~|\\$HOME|\\$\\{HOME\\})[\x22\x27]?/\\.claude/engram" + PATH_END);
const mentionsStore = (text) => PROJECT_STORE_MENTION.test(text)
  || new RegExp(esc(globalStore()) + PATH_END).test(text) || HOME_STORE_MENTION.test(text);

function withoutDataHeredocs(cmd) {
  for (const re of HEREDOC_QUOTED) {
    cmd = cmd.replace(re, (body, _delimiter, offset, whole) =>
      INTERPRETER_LINE.test(whole.slice(whole.lastIndexOf("\n", offset - 1) + 1, offset)) ? body : "");
  }
  return cmd;
}

const HEREDOC_OPENER = /<<-?\s*(['"]?)([A-Za-z_]\w*)\1/y;

function* shellSegments(cmd) {
  let quote = null, start = 0, pendingDelimiter = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === "\\") i++;
    else if (c === '"' || c === "'") quote = c;
    else if (c === "<" && cmd[i + 1] === "<" && cmd[i + 2] !== "<" && cmd[i - 1] !== "<") {
      HEREDOC_OPENER.lastIndex = i;
      const opener = HEREDOC_OPENER.exec(cmd);
      if (opener) { pendingDelimiter = opener[2]; i += opener[0].length - 1; }
    } else if (c === "\n" && pendingDelimiter) {
      const terminator = new RegExp(`^[ \\t]*${pendingDelimiter}[ \\t]*$`, "m").exec(cmd.slice(i + 1));
      pendingDelimiter = null;
      i = terminator ? i + 1 + terminator.index + terminator[0].length - 1 : cmd.length;
    } else if (c === "\n" || c === ";" || (c === "|" && cmd[i - 1] !== ">") || (c === "&" && !/[<>]/.test(cmd[i - 1] ?? "") && cmd[i + 1] !== ">")) {
      yield cmd.slice(start, i);
      start = i + 1;
    }
  }
  yield cmd.slice(start);
}

const REDIRECT_OPERATOR_AT = /\d*(?:&>>?|>>|>\||>&|>(?!\()|<<<|<<-?|<>|<&|<(?!\())/y;
const WRITING_OPERATORS = new Set([">", ">>", ">|", ">&", "&>", "&>>", "<>"]);
const FD_DUPLICATE = /^(?:\d+-?|-)$/;
const WORD_STOP = /[\s<>&()`;|]/;

// Splits one shell segment into its words and its redirect targets, honoring quotes.
// A word keeps `raw` (as typed) and `value` (quotes removed) because a store path
// can be split across quoted and bare pieces: "$HOME"/.claude/engram/x.
function parseSegment(text) {
  const words = [], writes = [];
  let i = 0;
  const readWord = () => {
    let raw = "", value = "";
    while (i < text.length && !WORD_STOP.test(text[i])) {
      const c = text[i];
      if (c === "\\") { raw += c + (text[i + 1] ?? ""); value += text[i + 1] ?? ""; i += 2; }
      else if (c === "'" || c === '"') {
        let end = i + 1;
        while (end < text.length && text[end] !== c) end += c === '"' && text[end] === "\\" ? 2 : 1;
        raw += text.slice(i, end + 1);
        value += text.slice(i + 1, end).replace(/\\(["\\$`])/g, "$1");
        i = end + 1;
      } else { raw += c; value += c; i++; }
    }
    return { raw, value };
  };
  while (i < text.length) {
    if (/\s/.test(text[i])) { i++; continue; }
    if (text[i] === "#") break;
    REDIRECT_OPERATOR_AT.lastIndex = i;
    const operator = REDIRECT_OPERATOR_AT.exec(text);
    if (operator) {
      i += operator[0].length;
      while (i < text.length && /\s/.test(text[i])) i++;
      const target = readWord();
      const kind = operator[0].replace(/^\d+/, "");
      if (target.raw && WRITING_OPERATORS.has(kind) && !(kind === ">&" && FD_DUPLICATE.test(target.value))) writes.push(target);
    } else if (WORD_STOP.test(text[i])) i++;
    else words.push(readWord());
  }
  return { words, writes };
}

const SHELL_KEYWORDS = new Set(["{", "}", "!", "if", "then", "else", "elif", "fi", "do", "done", "while", "until", "esac"]);
const REMOVES_OR_WRITES_EVERY_OPERAND = new Set(["rm", "unlink", "shred", "truncate", "touch", "mkdir", "rmdir", "tee", "mv", "ln"]);
const COPIES_TO_LAST_OPERAND = new Set(["cp", "install", "rsync"]);
const IN_PLACE_EDITORS = new Set(["sed", "perl"]);
const IN_PLACE_FLAG = /^(?:-[a-zA-Z]*i|--in-place)/;
const RUNS_ANOTHER_COMMAND = new Set(["eval", "source", ".", "xargs", "exec", "timeout", "nice", "ionice", "watch", "parallel", "busybox", "setsid", "stdbuf"]);
const FIND_ACTION = /^-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/;
const INTERPRETER_COMMAND = /^(?:python[\d.]*|node(?:js)?|ruby|perl|deno|bun|tsx|ts-node|php|sh|bash|zsh)$/;
const INLINE_CODE_FLAG = /^-(?:[a-zA-Z]*[ceEp][a-zA-Z]*|-eval|-print)?$/;
const SUBSTITUTION_OPENER = /\$\(|`|[<>]\(/g;
const SUBSTITUTION_CLOSER = { "`": "`" };
const UNRESOLVABLE_PATH = /[$`*?[{]|^~/;

const STORE_ROOT_PATH = /(?:^|\/)(?:\.engram|\.claude\/engram)\/?$/;
const isStoreRoot = (path) => STORE_ROOT_PATH.test(path) || path === globalStore();
const expandHome = (value) => value.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());

// Where a word points: the store by name, a resolved path, or nowhere the guard can tell.
function locate(word, directory) {
  const expanded = expandHome(word.value);
  const named = mentionsStore(word.raw) || mentionsStore(word.value);
  const resolvable = !UNRESOLVABLE_PATH.test(expanded) && (directory !== null || isAbsolute(expanded));
  return { word, named, path: resolvable ? resolve(directory ?? "/", expanded) : null };
}

function targetReason({ word, named, path }) {
  if (stashDirectory().test(word.value) || (path && stashDirectory().test(path))) return STASH_PATH_REASON;
  if (path && isRecordPath(path)) return RECORD_REASON;
  if (path === null || isStoreRoot(path)) return UNKNOWN_STORE_PATH_REASON;
  return STORE_PATH_REASON;
}

function writeReason(words, state, storeMentioned) {
  for (const word of words) {
    const where = locate(word, state.directory);
    if (where.named || (where.path !== null && isStorePath(where.path))) return targetReason(where);
    if (where.path === null && storeMentioned) return UNKNOWN_STORE_PATH_REASON;
  }
  return null;
}

function copyDestinations(command, operands) {
  const plain = [];
  let targetDirectory = null;
  for (let i = 0; i < operands.length; i++) {
    const { value } = operands[i];
    if (value === "-t" || value === "--target-directory") targetDirectory = operands[++i] ?? null;
    else if (value.startsWith("--target-directory=")) targetDirectory = { raw: value.slice(19), value: value.slice(19) };
    else if (!value.startsWith("-")) plain.push(operands[i]);
  }
  if (command === "install" && operands.some(({ value }) => /^-[a-zA-Z]*d/.test(value))) return plain;
  return targetDirectory ? [targetDirectory] : plain.slice(-1);
}

function changeDirectory(command, operands, directory) {
  if (command === "popd") return null;
  const target = operands.find(({ value }) => value === "-" || !value.startsWith("-"));
  if (!target) return homedir();
  return target.value === "-" ? null : locate(target, directory).path;
}

function segmentReason(text, state, storeMentioned, { inSubstitution = false } = {}) {
  const { words, writes } = parseSegment(text);
  const redirected = writeReason(writes, state, storeMentioned);
  if (redirected) return redirected;
  let first = 0;
  while (first < words.length && SHELL_KEYWORDS.has(words[first].value)) first++;
  const values = words.slice(first).map((word) => word.value);
  const at = commandWordIndex(values);
  if (at >= values.length) return null;
  const command = basename(values[at]);
  const operands = words.slice(first + at + 1);
  const operandsMinusOptions = operands.filter(({ value }) => !value.startsWith("-") || value.includes("="));
  const inStoreDirectory = state.directory !== null && isStorePath(state.directory);
  if (command === "cd" || command === "pushd" || command === "popd") {
    if (!inSubstitution) state.directory = changeDirectory(command, operands, state.directory);
    return null;
  }
  if (REMOVES_OR_WRITES_EVERY_OPERAND.has(command)) return writeReason(operandsMinusOptions, state, storeMentioned);
  if (COPIES_TO_LAST_OPERAND.has(command)) return writeReason(copyDestinations(command, operands), state, storeMentioned);
  if (command === "dd") {
    const outputs = operands.filter(({ value }) => value.startsWith("of=")).map(({ raw, value }) => ({ raw: raw.replace(/^of=/, ""), value: value.slice(3) }));
    return writeReason(outputs, state, storeMentioned);
  }
  if (IN_PLACE_EDITORS.has(command) && operands.some(({ value }) => IN_PLACE_FLAG.test(value))) return writeReason(operandsMinusOptions, state, storeMentioned);
  if (RUNS_ANOTHER_COMMAND.has(command) || (command === "find" && operands.some(({ value }) => FIND_ACTION.test(value)))) {
    return storeMentioned || inStoreDirectory ? UNKNOWN_STORE_PATH_REASON : null;
  }
  if (INTERPRETER_COMMAND.test(command)) {
    const runsInlineCode = operands.some(({ value }) => INLINE_CODE_FLAG.test(value)) || text.includes("<<");
    const mayWriteStore = mentionsStore(text) || inStoreDirectory
      || (storeMentioned && (state.directory === null || runsInlineCode));
    return mayWriteStore ? UNKNOWN_STORE_PATH_REASON : null;
  }
  return null;
}

function storePathWriteReason(cmd, storeMentioned, cwd) {
  const state = { directory: resolve(cwd || process.cwd()) };
  for (const segment of shellSegments(cmd)) {
    const reason = segmentReason(segment, state, storeMentioned);
    if (reason) return reason;
    for (const opener of segment.matchAll(SUBSTITUTION_OPENER)) {
      const innerStart = opener.index + opener[0].length;
      const innerEnd = segment.indexOf(SUBSTITUTION_CLOSER[opener[0]] ?? ")", innerStart);
      const inner = segmentReason(segment.slice(innerStart, innerEnd === -1 ? undefined : innerEnd), { ...state }, storeMentioned, { inSubstitution: true });
      if (inner) return inner;
    }
  }
  return null;
}

const stashDirectory = () => new RegExp("(?:\\.engram|\\.claude/engram|" + esc(globalStore()) + ")/stash" + PATH_END);
const pathWriteReason = (target) => stashDirectory().test(target) ? STASH_PATH_REASON : STORE_PATH_REASON;

function bashStoreWriteReason(cmd, { segmented = true, cwd } = {}) {
  if (!cmd) return null;
  cmd = withoutDataHeredocs(cmd);
  const invoked = bashInvocationReason(cmd);
  if (invoked) return invoked;
  const storeMentioned = mentionsStore(cmd);
  if (!segmented) {
    return storeMentioned && (EXEC_STORE_WRITE.test(cmd) || SCRIPT_WRITE.test(cmd))
      ? (stashDirectory().test(cmd) ? STASH_PATH_REASON : UNKNOWN_STORE_PATH_REASON) : null;
  }
  return storePathWriteReason(cmd, storeMentioned, cwd);
}

// A record is a top-level `*.md` in a store root; history/, stash/, PENDING and config.json are not.
function isRecordPath(p, cwd = process.cwd()) {
  if (!p) return false;
  const n = resolve(cwd, String(p).replace(/^~(?=\/)/, homedir()));
  const name = basename(n), dir = dirname(n);
  if (!name.endsWith(".md") || name === "PENDING.md") return false;
  return basename(dir) === ".engram" || dir === globalStore();
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const REC_NAME = "(?!PENDING\\.md)[^/\\s\x22\x27`;|&<>()]+\\.md" + PATH_END;
function storeRootSrc() {
  return "(?:\\S*\\.engram|(?:~|\\$HOME|\\$\\{HOME\\})/\\.claude/engram|" + esc(globalStore()) + ")";
}
function bashWritesRecord(cmd) {
  if (!cmd) return false;
  for (const re of HEREDOC_QUOTED) cmd = cmd.replace(re, "");
  const root = storeRootSrc();
  const rec = `${root}/${REC_NAME}`;
  const q = "[\x22\x27]?";
  const seg = "[^|;&\\n]*";
  const last = `${q}\\s*(?:$|[|;&\\n)])`;
  return [
    `>>?\\|?\\s*${q}${rec}`,
    `\\btee\\b${seg}${rec}`,
    `\\b(?:sed|perl)\\b${seg}\\s-[a-zA-Z]*i${seg}${rec}`,
    `\\b(?:rm|unlink|truncate|touch|shred|mv)\\b${seg}${rec}`,
    `\\b(?:cp|install|ln|rsync)\\b${seg}\\s${q}${rec}${last}`,
    `\\b(?:cp|mv|install|ln|rsync)\\b${seg}\\.md${q}\\s+${q}${root}/?${last}`,
    `\\bdd\\b${seg}\\bof=${q}${rec}`,
  ].some((src) => new RegExp(src).test(cmd))
    || (new RegExp(rec).test(cmd) && /\b(python3?|node|ruby|perl|deno|bun)\b/.test(cmd) && SCRIPT_WRITE.test(cmd));
}


function toolCall(ev) {
  let ti = ev.tool_input || {};
  if (typeof ti === "string") {
    try { ti = JSON.parse(ti); } catch { ti = { input: ti }; }
  }
  return { tool: String(ev.tool_name || "").split(".").at(-1), ti };
}

function patchTargets(text, cwd) {
  return [...String(text).matchAll(/\*\*\* (?:Add File|Update File|Delete File|Move to): ([^\n"'\\]+)/g)]
    .map((m) => resolve(cwd || process.cwd(), m[1].trim()));
}

// The capture skill's own save script, run exactly once via node: no chaining,
// no redirection, no substitution. Its stdin may come from a quoted heredoc or
// from a single echo/printf with a literal argument.
const SAFE_WORD = /^(?:[\w./:=@%+,-]+|'[^']*'|"[^"$`\\!]*")$/;
const WORD = /[\w./:=@%+,-]+|'[^']*'|"[^"$`\\!]*"/y;
const QUOTED_HEREDOC_START = /^([^\n]*?)\s*<<-?\s*(?:'([A-Za-z_]\w*)'|"([A-Za-z_]\w*)")[ \t]*$/;
const STDIN_ECHO = /^(?:echo|printf)(?:[ \t]+-[a-zA-Z]+)*[ \t]+(?:'[^']*'|"[^"$`\\!]*")[ \t]*\|[ \t]*([^\n|]+)$/;

function commandWords(text) {
  const words = [];
  for (let i = 0; i < text.length;) {
    if (text[i] === " " || text[i] === "\t") { i++; continue; }
    WORD.lastIndex = i;
    const match = WORD.exec(text);
    if (!match || !SAFE_WORD.test(match[0])) return null;
    words.push(match[0]);
    i = WORD.lastIndex;
    if (i < text.length && text[i] !== " " && text[i] !== "\t") return null;
  }
  return words;
}

function canonical(p) {
  const abs = resolve(p);
  try { return existsSync(abs) ? realpathSync(abs) : abs; } catch { return abs; }
}

function isSaveInvocation(words, cwd) {
  if (!words || words.length < 2 || words[0] !== "node") return false;
  const script = words[1].replace(/^(['"])(.*)\1$/, "$2");
  return canonical(resolve(cwd || process.cwd(), script)) === canonical(SAVE_SCRIPT);
}

function stdinFeed(command) {
  const lines = command.trimEnd().split("\n");
  const heredoc = lines[0].match(QUOTED_HEREDOC_START);
  if (heredoc) {
    const delimiter = heredoc[2] || heredoc[3];
    const end = lines.indexOf(delimiter, 1);
    return end === lines.length - 1 ? heredoc[1] : null;
  }
  if (lines.length !== 1) return null;
  const echoed = command.trim().match(STDIN_ECHO);
  return echoed ? echoed[1] : command.trim();
}

function shellCommandSavesRecord(command, cwd) {
  const invocation = stdinFeed(String(command));
  return invocation !== null && isSaveInvocation(commandWords(invocation.trim()), cwd);
}

const EXEC_SHELL_CALL = /^\s*await\s+tools\.exec_command\(\{\s*cmd:\s*("(?:[^"\\\n]|\\.)*")\s*\}\);?\s*$/;

function isCaptureSave(ev) {
  const { tool, ti } = toolCall(ev);
  if (["Bash", "exec_command"].includes(tool)) return shellCommandSavesRecord(ti.command || ti.cmd || "", ev.cwd);
  if (tool === "exec") {
    const call = String(ti.code || ti.input || "").match(EXEC_SHELL_CALL);
    return Boolean(call) && shellCommandSavesRecord(JSON.parse(call[1]), ev.cwd);
  }
  return false;
}

function storeWriteReason(ev) {
  const { tool, ti } = toolCall(ev);
  if (["Write", "Edit", "MultiEdit"].includes(tool)) {
    return isStorePath(ti.file_path, ev.cwd) ? pathWriteReason(resolve(ev.cwd || process.cwd(), String(ti.file_path).replace(/^~(?=\/)/, homedir()))) : null;
  }
  if (["Bash", "exec_command"].includes(tool)) return bashStoreWriteReason(ti.command || ti.cmd || "", { cwd: ev.cwd });
  if (tool === "apply_patch") {
    for (const line of String(ti.input || ti.patch || "").split("\n")) {
      const match = line.match(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/);
      const path = match && resolve(ev.cwd || process.cwd(), match[1]);
      if (path && isStorePath(path)) return pathWriteReason(path);
    }
    return null;
  }
  if (tool === "exec") {
    const code = String(ti.code || ti.input || "");
    const patched = code.match(/\*\*\* (?:Add File|Update File|Delete File|Move to): [^\n]*\.engram\/[^\n]*/);
    return bashStoreWriteReason(code, { segmented: false, cwd: ev.cwd }) ?? execInvocationReason(code) ?? (patched && pathWriteReason(patched[0]));
  }
  return null;
}

const SAVE_SCRIPT_NAME = /(?:^|\/)save\.mjs$/;
const SCRIPT_INTERPRETERS = new Set(["node", "nodejs", "bun", "deno", "tsx", "ts-node", "python", "python3", "ruby", "perl", "sh", "bash", "zsh"]);
const EXEC_CODE_SEPARATORS = /[\n;&|"'`{}()]/;

const unquoted = (token) => token.replace(/^(["'])(.*)\1$/, "$2");

function commandWordIndex(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const valueOptions = WRAPPER_OPTIONS_WITH_VALUE.get(tokens[i]);
    if (ASSIGNMENT.test(tokens[i])) { i++; continue; }
    if (!valueOptions) break;
    i++;
    while (tokens[i]?.startsWith("-")) i += valueOptions.includes(tokens[i]) ? 2 : 1;
  }
  return i;
}

function segmentExecutesSaveScript(segment) {
  const tokens = [...tokensOf(segment)].map(unquoted);
  const at = commandWordIndex(tokens);
  const command = tokens[at];
  if (command === undefined) return false;
  if (SAVE_SCRIPT_NAME.test(command)) return true;
  return SCRIPT_INTERPRETERS.has(command.split("/").pop())
    && tokens.slice(at + 1).some((token) => SAVE_SCRIPT_NAME.test(token));
}

function executesSaveScript(text, segments) {
  for (const re of HEREDOC_QUOTED) text = text.replace(re, "");
  for (const segment of segments(text)) if (segmentExecutesSaveScript(segment)) return true;
  return false;
}

const shellExecutesSaveScript = (command) => executesSaveScript(command, commandSegments);
const execCodeExecutesSaveScript = (code) => executesSaveScript(code, (text) => text.split(EXEC_CODE_SEPARATORS));

function runsSaveScript(ev) {
  const { tool, ti } = toolCall(ev);
  if (["Bash", "exec_command"].includes(tool)) return shellExecutesSaveScript(ti.command || ti.cmd || "");
  if (tool === "exec") return execCodeExecutesSaveScript(String(ti.code || ti.input || ""));
  return false;
}

function isRecordWrite(ev) {
  const { tool, ti } = toolCall(ev);
  if (["Write", "Edit", "MultiEdit"].includes(tool)) return isRecordPath(ti.file_path, ev.cwd);
  if (["Bash", "exec_command"].includes(tool)) {
    const command = ti.command || ti.cmd || "";
    return bashWritesRecord(command) || shellExecutesSaveScript(command);
  }
  if (tool === "apply_patch") return patchTargets(ti.input || ti.patch || "", ev.cwd).some((p) => isRecordPath(p));
  if (tool === "exec") {
    const code = String(ti.code || ti.input || "");
    return bashWritesRecord(code) || execCodeExecutesSaveScript(code) || patchTargets(code, ev.cwd).some((p) => isRecordPath(p));
  }
  return false;
}

function emit(decision, reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: decision,
      permissionDecisionReason: reason,
    },
  }));
}

try {
  const registry = await import("../lib/handoff-commands.mjs");
  ({ commandWritesStore } = registry);
  if (typeof commandWritesStore !== "function") throw new Error("command registry derives no write decision");
  knownCommandNames = registry.COMMANDS.flatMap((c) => [c.name, ...(c.aliases ?? [])]);
  const { importHandoffCommands } = await import("../lib/torch-forward.mjs");
  handoffUnloadable = Boolean((await importHandoffCommands()).unloadable);
  const ev = readEvent();
  if (process.env.ENGRAM_CHAIN_RUN && (isCaptureSave(ev) || runsSaveScript(ev))) emit("deny", CHAIN_REASON);
  else if (!isCaptureSave(ev)) {
    const reason = isRecordWrite(ev) ? RECORD_REASON : storeWriteReason(ev);
    if (reason) emit(DECISION, reason);
  }
  // no output, exit 0 → defer to normal flow (allow).
} catch {
  emit("ask", REASON);   // fail toward the gate, never a silent write or a hard block
}
