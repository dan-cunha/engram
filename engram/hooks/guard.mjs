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
import { resolve, join, sep, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const DECISION = "ask";   // "ask" (inline gate) | "deny" (hard block)
const REASON =
  "engram store write — approve to persist to memory. The model does not write memory autonomously; this is your explicit gate.";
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

// Bash write-vectors: an engram or torch invocation the command registry marks as a store
// write, or a redirect/copy/edit into a store path. Read invocations (bare
// resume/`stash ls`) and plain reads (cat/grep) pass through.
//
// Whether an invocation writes is decided once, by the registry's commandWritesStore;
// the Bash and exec paths differ only in how they find invocations. Bash finds them
// at command position (string start or just after a shell separator: newline ; && ||
// | & subshell/substitution `(` backtick, past wrappers and the binary's path), so a
// bare MENTION of the token — a quoted commit message, an echo/grep argument —
// doesn't trip the gate. The exec tools carry code whose strings hold the commands,
// so any `engram <args>` or `torch <args>` in the code counts, except inside a comment.
const INVOCATION_TOKEN = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
const STORE_BINARY = /^["']?(?:\S*\/)?(?:engram|torch)["']?$/;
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
let commandWritesStore;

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
  if (!STORE_BINARY.test(at(i) ?? "")) return null;
  for (const token of stream) tokens.push(token);
  return withoutRedirections(tokens.slice(i + 1));
}

function bashInvokesEngramWrite(cmd) {
  for (const segment of commandSegments(cmd)) {
    const args = engramArguments(segment);
    if (args && commandWritesStore(args)) return true;
  }
  return false;
}

const EXEC_CODE_UNIT = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|("|'|`)((?:\\[\s\S]|(?!\1)[^\\])*)\1|\b(?:engram|torch)\s+([^;|&\n]*)/g;
const EXEC_INVOCATION = /\b(?:engram|torch)\s+([^;|&\n]*)/g;

function* execInvocationArguments(code) {
  for (const [, , literal, bareArguments] of code.matchAll(EXEC_CODE_UNIT)) {
    if (bareArguments !== undefined) yield bareArguments;
    else if (literal !== undefined) {
      for (const [, literalArguments] of literal.replace(/\\(["'`])/g, "$1").matchAll(EXEC_INVOCATION)) yield literalArguments;
    }
  }
}

function execInvokesEngramWrite(code) {
  for (const args of execInvocationArguments(code)) {
    if (commandWritesStore(withoutRedirections([...tokensOf(args)]))) return true;
  }
  return false;
}

const WRITE_TOKEN = /(^|\s)(cp|mv|rm|mkdir|dd|tee|truncate|install|sed\s+-i)\b|(^|\s)>>?/;

// A quoted heredoc body is DATA, not commands — the shell never expands or runs
// it. Torch bodies get piped in that way (`engram fit <<'TORCH' … TORCH`) and
// routinely name `.engram/…`, contain a `>`, or quote an `engram stash` line, all
// of which would otherwise read as a write and gate a pure measurement. Strip
// the body before scanning. The opening `engram stash --yes <<'EOF'` sits
// outside the stripped region, so its gate is untouched.
const SCRIPT_WRITE = /\b(write_text|write_bytes|writeFile(?:Sync)?|appendFile(?:Sync)?|unlink|rmtree|remove|mkdir|makedirs)\b|\bopen\([^\n]*[\x22\x27][wax][+b]?[\x22\x27]/;
const HEREDOC_QUOTED = [
  /<<-?\s*'([A-Za-z_]\w*)'[\s\S]*?^\s*\1\s*$/gm,
  /<<-?\s*"([A-Za-z_]\w*)"[\s\S]*?^\s*\1\s*$/gm,
];
const PATH_END = "(?=$|[\\s/\x22\x27`;|&<>)*?[{},])";
const PROJECT_STORE_MENTION = new RegExp("(?:^|[\\s/\x22\x27>={,:(])\\.engram" + PATH_END);
const HOME_STORE_MENTION = new RegExp("(?:~|\\$HOME|\\$\\{HOME\\})[\x22\x27]?/\\.claude/engram" + PATH_END);
function bashWritesStore(cmd) {
  if (!cmd) return false;
  for (const re of HEREDOC_QUOTED) cmd = cmd.replace(re, "");
  if (bashInvokesEngramWrite(cmd)) return true;
  const touchesStore = PROJECT_STORE_MENTION.test(cmd)
    || new RegExp(esc(globalStore()) + PATH_END).test(cmd) || HOME_STORE_MENTION.test(cmd);
  return touchesStore && (WRITE_TOKEN.test(cmd) || SCRIPT_WRITE.test(cmd) || /\b(rm|python3?|node|ruby|perl)\b/.test(cmd));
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

function isStoreWrite(ev) {
  const { tool, ti } = toolCall(ev);
  if (["Write", "Edit", "MultiEdit"].includes(tool)) return isStorePath(ti.file_path, ev.cwd);
  if (["Bash", "exec_command"].includes(tool)) return bashWritesStore(ti.command || ti.cmd || "");
  if (tool === "apply_patch") {
    return String(ti.input || ti.patch || "").split("\n").some((line) => {
      const match = line.match(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/);
      return match && isStorePath(resolve(ev.cwd || process.cwd(), match[1]));
    });
  }
  if (tool === "exec") {
    const code = String(ti.code || ti.input || "");
    return bashWritesStore(code) || execInvokesEngramWrite(code)
      || /\*\*\* (?:Add File|Update File|Delete File|Move to): [^\n]*\.engram\//.test(code);
  }
  return false;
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
  ({ commandWritesStore } = await import("../lib/commands/index.mjs"));
  if (typeof commandWritesStore !== "function") throw new Error("command registry derives no write decision");
  const ev = readEvent();
  if (process.env.ENGRAM_CHAIN_RUN && (isCaptureSave(ev) || runsSaveScript(ev))) emit("deny", CHAIN_REASON);
  else if (!isCaptureSave(ev)) {
    if (isRecordWrite(ev)) emit(DECISION, RECORD_REASON);
    else if (isStoreWrite(ev)) emit(DECISION, REASON);
  }
  // no output, exit 0 → defer to normal flow (allow).
} catch {
  emit("ask", REASON);   // fail toward the gate, never a silent write or a hard block
}
