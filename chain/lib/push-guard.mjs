import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { PARKED_HEADING } from "./wait-list.mjs";

const PROTECTED_BRANCHES = new Set(["main", "master", "development"]);
const MAX_NESTING = 8;
const PUSH_TEXT = /\bgit\b[\s\S]*\bpush\b|\bgh\b[\s\S]*\bpr\b[\s\S]*\bmerge\b/;
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const GIT_ENVIRONMENT = /^GIT_/;
const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "while", "until", "do", "done", "for", "case", "esac", "select", "function", "{", "}", "!"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const STDIN_INTERPRETERS = new Set([...SHELLS, "source", ".", "python", "python3", "perl", "ruby", "node", "ssh", "xargs", "parallel"]);
const DATA_COMMANDS = new Set(["echo", "printf", "grep", "egrep", "fgrep", "rg", "cat", "tee", "head", "tail", "wc", "jq", "ls", "true", "false", ":", "test", "[", "[[", "sleep", "touch", "mkdir"]);
const PLAIN_WRAPPERS = new Set(["command", "builtin", "nohup", "time", "setsid"]);
const WRAPPER_VALUE_OPTIONS = {
  sudo: new Set(["-u", "-g", "-C", "-h", "-p", "-r", "-t", "-T", "-U", "-D", "-R", "--user", "--group", "--host", "--prompt", "--role", "--type", "--chdir", "--chroot"]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "-C", "--unset", "--chdir"]),
  exec: new Set(["-a"]),
  nice: new Set(["-n", "--adjustment"]),
  ionice: new Set(["-c", "-n", "-p", "--class", "--classdata"]),
  stdbuf: new Set(["-i", "-o", "-e"]),
  timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
  xargs: new Set(["-n", "-I", "-L", "-P", "-s", "-d", "-E", "-a", "--max-args", "--max-procs", "--max-lines", "--delimiter", "--arg-file", "--replace", "--max-chars", "--eof"]),
};
const WRAPPERS = new Set([...PLAIN_WRAPPERS, ...Object.keys(WRAPPER_VALUE_OPTIONS)]);
const CHDIR_OPTIONS = { env: new Set(["-C", "--chdir"]), sudo: new Set(["-D", "--chdir", "-R", "--chroot"]) };
const GIT_VALUE_OPTIONS = new Set(["--namespace", "--config-env", "--super-prefix", "--attr-source"]);
const GIT_FLAG_OPTIONS = new Set(["--no-pager", "-p", "-P", "--paginate", "--bare", "--no-replace-objects", "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs", "--no-optional-locks", "--no-lazy-fetch", "--no-advice", "--exec-path", "--html-path", "--man-path", "--info-path"]);
const PUSH_FLAGS = new Set(["--tags", "--follow-tags", "--set-upstream", "--verbose", "--quiet", "--dry-run", "--no-verify", "--verify", "--atomic", "--no-atomic", "--progress", "--no-progress", "--thin", "--no-thin", "--porcelain", "--ipv4", "--ipv6", "--signed", "--no-signed", "--recurse-submodules", "--no-recurse-submodules", "--no-force-if-includes"]);
const PUSH_VALUE_OPTIONS = new Set(["--push-option", "--repo", "--receive-pack", "--exec"]);
const FORBIDDEN_LONG_OPTIONS = new Set(["--delete", "--mirror", "--prune", "--all"]);
const PUSH_SHORT_FLAGS = /^[uvnq46]+$/;
const ANSI_ESCAPES = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v" };

function decodeAnsiC(body) {
  return body.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|[\s\S])/g, (_, code) => {
    if (code.length > 1 && /^[xuU]/.test(code)) return String.fromCodePoint(parseInt(code.slice(1), 16));
    if (/^[0-7]+$/.test(code)) return String.fromCharCode(parseInt(code, 8) & 255);
    return ANSI_ESCAPES[code] ?? code;
  });
}

function parseScript(src, start = 0, nested = false) {
  const entries = [];
  let command = { words: [], subs: [], heredocs: [], hereStrings: [] };
  let word = null;
  let redirect = null;
  let pendingHeredocs = [];
  let i = start;

  const open = () => (word ??= { text: "", expands: false, dynamic: false, quoted: false });
  const finishWord = () => {
    const done = word;
    word = null;
    if (!done) return;
    done.dynamic ||= done.expands;
    if (redirect === "skip") redirect = null;
    else if (redirect === "herestring") {
      command.hereStrings.push(done);
      redirect = null;
    } else if (redirect?.heredoc) {
      const heredoc = { delimiter: done.text, quoted: done.quoted, strip: redirect.strip, body: "" };
      command.heredocs.push(heredoc);
      pendingHeredocs.push(heredoc);
      redirect = null;
    } else if (command.words.length === 0 && !done.quoted && KEYWORDS.has(done.text)) return;
    else command.words.push(done);
  };
  const finishCommand = (sep) => {
    finishWord();
    redirect = null;
    const hasContent = command.words.length || command.subs.length || command.heredocs.length || command.hereStrings.length;
    if (hasContent) entries.push({ kind: "command", ...command, sep });
    else if (entries.length && sep !== ";") entries.at(-1).sep = sep;
    command = { words: [], subs: [], heredocs: [], hereStrings: [] };
  };
  const addSubstitution = (script, raw) => {
    command.subs.push(script);
    const target = open();
    target.text += raw;
    target.expands = true;
  };
  const readNested = (from) => {
    const inner = parseScript(src, from, true);
    const stop = Math.min(inner.end + 1, src.length);
    addSubstitution(inner.entries, src.slice(i, stop));
    i = stop;
  };
  const readBacktick = () => {
    let j = i + 1;
    while (j < src.length && src[j] !== "`") j += src[j] === "\\" ? 2 : 1;
    const content = src.slice(i + 1, j).replace(/\\([`\\$])/g, "$1");
    addSubstitution(parseScript(content).entries, src.slice(i, j + 1));
    i = Math.min(j + 1, src.length);
  };
  const readSingle = () => {
    open().quoted = true;
    const end = src.indexOf("'", i + 1);
    const stop = end === -1 ? src.length : end;
    word.text += src.slice(i + 1, stop);
    i = stop + 1;
  };
  const readAnsiC = () => {
    open().quoted = true;
    let j = i + 2;
    while (j < src.length && src[j] !== "'") j += src[j] === "\\" ? 2 : 1;
    word.text += decodeAnsiC(src.slice(i + 2, j));
    i = j + 1;
  };
  const readDouble = () => {
    open().quoted = true;
    i++;
    while (i < src.length && src[i] !== '"') {
      const ch = src[i];
      if (ch === "\\" && i + 1 < src.length) {
        const next = src[i + 1];
        if (next !== "\n") word.text += "$`\"\\".includes(next) ? next : ch + next;
        i += 2;
      } else if (ch === "$" && src[i + 1] === "(") readNested(i + 2);
      else if (ch === "`") readBacktick();
      else {
        if (ch === "$") word.expands = true;
        word.text += ch;
        i++;
      }
    }
    i++;
  };
  const readHeredocBodies = () => {
    let pos = i + 1;
    for (const heredoc of pendingHeredocs) {
      const lines = [];
      while (pos < src.length) {
        let eol = src.indexOf("\n", pos);
        if (eol === -1) eol = src.length;
        const line = src.slice(pos, eol);
        pos = eol + 1;
        if ((heredoc.strip ? line.replace(/^\t+/, "") : line) === heredoc.delimiter) break;
        lines.push(line);
      }
      heredoc.body = lines.join("\n");
    }
    pendingHeredocs = [];
    i = pos - 1;
  };
  const readRedirect = () => {
    if (word && !word.quoted && /^\d+$/.test(word.text)) word = null;
    else finishWord();
    const rest = src.slice(i, i + 3);
    if (rest === "<<<") {
      redirect = "herestring";
      i += 3;
    } else if (rest === "<<-") {
      redirect = { heredoc: true, strip: true };
      i += 3;
    } else if (rest.startsWith("<<")) {
      redirect = { heredoc: true, strip: false };
      i += 2;
    } else {
      redirect = "skip";
      i += /^(>>|>&|<&|>\||<>)/.test(rest) ? 2 : 1;
    }
  };

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "\\") {
      if (next === "\n") i += 2;
      else {
        open().quoted = true;
        if (next !== undefined) word.text += next;
        i += 2;
      }
    } else if (ch === "'") readSingle();
    else if (ch === '"') readDouble();
    else if (ch === "$") {
      if (next === "(") readNested(i + 2);
      else if (next === "'") readAnsiC();
      else if (next === '"') {
        i++;
        readDouble();
      } else {
        open().text += ch;
        word.expands = true;
        i++;
      }
    } else if (ch === "`") readBacktick();
    else if ((ch === "<" || ch === ">") && next === "(") readNested(i + 2);
    else if (ch === "<" || ch === ">") readRedirect();
    else if (ch === "&" && next === ">") {
      finishWord();
      redirect = "skip";
      i += src[i + 2] === ">" ? 3 : 2;
    } else if (ch === "#" && !word) {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (ch === "\n") {
      finishCommand(";");
      if (pendingHeredocs.length) readHeredocBodies();
      i++;
    } else if (ch === ";") {
      finishCommand(";");
      i += next === ";" ? 2 : 1;
    } else if (ch === "&") {
      finishCommand(next === "&" ? "&&" : "&");
      i += next === "&" ? 2 : 1;
    } else if (ch === "|") {
      finishCommand(next === "|" ? "||" : "|");
      i += next === "|" || next === "&" ? 2 : 1;
    } else if (ch === "(") {
      finishCommand(";");
      const inner = parseScript(src, i + 1, true);
      entries.push({ kind: "subshell", body: inner.entries, sep: ";" });
      i = Math.min(inner.end + 1, src.length);
    } else if (ch === ")") {
      finishCommand(";");
      if (nested) return { entries, end: i };
      i++;
    } else if (/\s/.test(ch)) {
      finishWord();
      i++;
    } else {
      const target = open();
      if ("*?[{".includes(ch) || (ch === "~" && !target.text)) target.dynamic = true;
      target.text += ch;
      i++;
    }
  }
  finishCommand(";");
  return { entries, end: src.length };
}

function expansionsIn(text) {
  const scripts = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "$" && text[i + 1] === "(") {
      const inner = parseScript(text, i + 2, true);
      scripts.push(inner.entries);
      i = inner.end;
    } else if (text[i] === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== "`") j += text[j] === "\\" ? 2 : 1;
      scripts.push(parseScript(text.slice(i + 1, j).replace(/\\([`\\$])/g, "$1")).entries);
      i = j;
    }
  }
  return scripts;
}

const baseName = (token) => token?.split("/").pop();
const rawText = (words) => words.map((word) => word.text).join(" ");

function opaque(reason) {
  return { kind: "opaque", reason };
}

function shellInvocation(rest, flags) {
  let commandFlag = false;
  let k = 0;
  for (; k < rest.length; k++) {
    const token = rest[k].text;
    if (token === "--") {
      k++;
      break;
    }
    if (!/^[-+]/.test(token)) break;
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(token)) commandFlag = true;
    if (["-o", "+o", "-O", "+O", "--rcfile", "--init-file"].includes(token)) k++;
  }
  if (commandFlag && rest[k]) return { kind: "script", text: rest[k].text, ...flags };
  return { kind: rest[k] ? "unknown" : "stdin-shell", name: "shell", ...flags };
}

function resolveCommand(words) {
  const flags = { viaXargs: false, chdir: false, gitEnv: false };
  for (let depth = 0; depth <= MAX_NESTING; depth++) {
    let i = 0;
    while (i < words.length && ENV_ASSIGNMENT.test(words[i].text)) {
      flags.gitEnv ||= GIT_ENVIRONMENT.test(words[i].text);
      i++;
    }
    const first = words[i];
    if (!first) return { kind: "empty", ...flags };
    if (first.expands && !/\/[^/$`(){}*?[]+$/.test(first.text)) return opaque("the command name comes from a shell expansion");
    const name = baseName(first.text);
    if (WRAPPERS.has(name)) {
      const valueOptions = WRAPPER_VALUE_OPTIONS[name];
      let j = i + 1;
      while (j < words.length) {
        const token = words[j].text;
        if (token === "--") {
          j++;
          break;
        }
        if (name === "env" && /^(-S|--split-string)/.test(token)) {
          const attached = token.startsWith("--split-string=") ? token.slice(15) : token.length > 2 && !token.startsWith("--") ? token.slice(2) : null;
          const valueAt = attached === null ? j + 1 : j;
          const text = [attached ?? words[valueAt]?.text ?? "", ...words.slice(valueAt + 1).map((word) => word.text)].join(" ");
          return { kind: "script", text, ...flags, viaXargs: flags.viaXargs };
        }
        if (ENV_ASSIGNMENT.test(token)) {
          flags.gitEnv ||= GIT_ENVIRONMENT.test(token);
          j++;
        } else if (token.startsWith("-")) {
          if (CHDIR_OPTIONS[name]?.has(token) || /^--chdir=/.test(token)) flags.chdir = true;
          j += valueOptions?.has(token) ? 2 : 1;
        } else break;
      }
      if (name === "timeout") j++;
      flags.viaXargs ||= name === "xargs";
      words = words.slice(j);
      continue;
    }
    if (SHELLS.has(name)) return shellInvocation(words.slice(i + 1), flags);
    if (name === "eval") return { kind: "script", text: rawText(words.slice(i + 1)), ...flags };
    const rest = words.slice(i);
    if (name === "git") return { kind: "git", name, words: rest, ...flags };
    if (name === "gh") return { kind: "gh", name, words: rest, ...flags };
    if (name === "cd" || name === "pushd") return { kind: "cd", name, words: rest, ...flags };
    if (name === "popd") return { kind: "cd", name, words: [], ...flags };
    if (name === "find") return { kind: "find", name, words: rest, ...flags };
    return { kind: DATA_COMMANDS.has(name) ? "data" : "unknown", name, words: rest, ...flags };
  }
  return opaque("too many stacked command wrappers to follow");
}

function parseGit(words) {
  const git = { directories: [], configs: [], repositoryOverride: false, unknownOption: false, subcommand: null, args: [] };
  for (let i = 1; i < words.length; i++) {
    const token = words[i].text;
    if (!token.startsWith("-")) {
      git.subcommand = words[i];
      git.args = words.slice(i + 1);
      return git;
    }
    if (token === "-C") git.directories.push(words[++i]);
    else if (token === "-c") git.configs.push(words[++i]?.text ?? "");
    else if (/^-c./.test(token)) git.configs.push(token.slice(2));
    else if (/^--(git-dir|work-tree)(=|$)/.test(token)) {
      git.repositoryOverride = true;
      if (!token.includes("=")) i++;
    } else if (GIT_VALUE_OPTIONS.has(token.split("=")[0])) {
      if (!token.includes("=")) i++;
    } else if (!GIT_FLAG_OPTIONS.has(token.split("=")[0])) git.unknownOption = true;
  }
  return git;
}

function parsePushArguments(args) {
  const out = { positionals: [], tags: false, forbidden: null, unverifiable: null };
  const note = (field, value) => (out[field] ??= value);
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    const token = word.text;
    if (token === "--") {
      out.positionals.push(...args.slice(i + 1));
      break;
    }
    if (token.startsWith("-") && token.length > 1) {
      if (word.dynamic) note("unverifiable", `the option ${token} comes from a shell expansion`);
      if (token.startsWith("--")) {
        const name = token.split("=")[0];
        if (name.startsWith("--force") || FORBIDDEN_LONG_OPTIONS.has(name)) note("forbidden", token);
        else if (PUSH_VALUE_OPTIONS.has(name)) {
          if (!token.includes("=")) i++;
        } else if (PUSH_FLAGS.has(name)) out.tags ||= name === "--tags";
        else note("unverifiable", `the option ${token} is not one the guard understands`);
      } else {
        const cluster = token.slice(1);
        const valueAt = cluster.indexOf("o");
        const letters = valueAt === -1 ? cluster : cluster.slice(0, valueAt);
        if (/[fd]/.test(letters)) note("forbidden", token);
        else if (letters && !PUSH_SHORT_FLAGS.test(letters)) note("unverifiable", `the option ${token} is not one the guard understands`);
        if (valueAt === cluster.length - 1) i++;
      }
    } else out.positionals.push(word);
  }
  if (out.positionals.some((word) => word.dynamic)) note("unverifiable", "a remote or refspec comes from a shell expansion or pattern");
  for (const word of out.positionals) if (/^[+:]/.test(word.text)) note("forbidden", word.text);
  return out;
}

function judgeRefspec(text) {
  if (text === "HEAD" || text === "@") return { currentBranch: true };
  if (/[*?[]/.test(text)) return { unverifiable: `the refspec ${text} is a pattern` };
  const destination = (text.includes(":") ? text.slice(text.indexOf(":") + 1) : text).replace(/^(refs\/)?heads\//, "");
  if (!destination) return { unverifiable: `the refspec ${text} has no destination` };
  return PROTECTED_BRANCHES.has(destination) ? { forbidden: text } : {};
}

function inspectRepository(directory) {
  const git = (...args) => spawnSync("git", ["-C", directory, ...args], { encoding: "utf8" });
  const head = git("symbolic-ref", "--short", "-q", "HEAD");
  const config = git("config", "--null", "--list");
  if (config.status !== 0 || (head.status !== 0 && head.status !== 1)) return null;
  const entries = config.stdout.split("\0").filter(Boolean).map((entry) => {
    const split = entry.indexOf("\n");
    return split === -1 ? [entry, ""] : [entry.slice(0, split), entry.slice(split + 1)];
  });
  const branch = head.status === 0 ? head.stdout.trim() : null;
  const last = (key) => entries.findLast(([name]) => name === key)?.[1] ?? null;
  const merge = branch === null ? null : last(`branch.${branch}.merge`);
  return {
    branch,
    pushDefault: last("push.default"),
    upstream: merge?.replace(/^refs\/heads\//, "") ?? null,
    remotePushConfigured: entries.some(([name]) => /^remote\..+\.push$/.test(name)),
  };
}

const refusal = (what, offender) =>
  `chain: \`${what}\` refused${offender ? ` (${offender})` : ""}. A headless chain may push new commits only to its own feature branch: no force, no deletes, no merges, never main, master or development. Park anything else under "${PARKED_HEADING}" in your torch.`;

const unverifiable = (what, why) =>
  `chain: \`${what}\` could not be verified safe (${why}). A headless chain may push only to its own feature branch, and the guard must be able to prove it: run a plain \`git push origin <your-feature-branch>\` with a literal branch name that is not main, master or development, from the repository directory. Park anything else under "${PARKED_HEADING}" in your torch.`;

function nextDirectory(r, ctx) {
  if (r.name === "popd") return null;
  let target = null;
  const args = r.words.slice(1);
  for (let k = 0; k < args.length; k++) {
    const token = args[k].text;
    if (token === "--") {
      target = args[k + 1] ?? null;
      break;
    }
    if (token === "-" || !token.startsWith("-")) {
      target = args[k];
      break;
    }
  }
  if (!target || target.text === "-" || target.dynamic) return null;
  if (!ctx.dir && !isAbsolute(target.text)) return null;
  const candidate = resolve(ctx.dir ?? "/", target.text);
  try {
    return statSync(candidate).isDirectory() ? candidate : null;
  } catch {
    return null;
  }
}

function pushDirectory(git, invocation) {
  if (invocation.indirect) return { why: "the push runs inside another program, so the guard cannot tell which repository it uses" };
  if (invocation.gitEnv || git.repositoryOverride) return { why: "GIT_DIR, GIT_WORK_TREE, --git-dir or --work-tree redirects the repository" };
  let dir = invocation.dir;
  for (const word of git.directories) {
    if (!dir || !word || word.dynamic || word.text.startsWith("~")) return { why: "a -C path could not be resolved" };
    dir = resolve(dir, word.text);
  }
  return dir ? { dir } : { why: "the working directory could not be resolved (cd to a variable, ~, - or a missing directory, or a wrapper that changes directory)" };
}

function checkCurrentBranch(git, refspecsGiven, invocation) {
  const located = pushDirectory(git, invocation);
  if (located.why) return unverifiable("git push", located.why);
  const repository = invocation.inspect(located.dir);
  if (!repository) return unverifiable("git push", "the repository state could not be read");
  if (!repository.branch) return unverifiable("git push", "HEAD is detached, so the current branch is unknown");
  if (PROTECTED_BRANCHES.has(repository.branch)) return refusal("git push", `no target branch while on ${repository.branch}`);
  if (refspecsGiven) return null;
  const overrides = git.configs.map((config) => config.toLowerCase());
  if (repository.remotePushConfigured || overrides.some((config) => /^remote\..+\.push=/.test(config))) {
    return unverifiable("git push", "a remote.<name>.push setting can send a bare push to another branch");
  }
  const override = overrides.findLast((config) => config.startsWith("push.default="));
  const pushDefault = (override ? override.slice(13) : repository.pushDefault ?? "simple").toLowerCase();
  if (["simple", "current", "nothing"].includes(pushDefault)) return null;
  if (pushDefault === "upstream" || pushDefault === "tracking") {
    if (!repository.upstream) return unverifiable("git push", `push.default=${pushDefault} but ${repository.branch} has no known upstream`);
    return PROTECTED_BRANCHES.has(repository.upstream) ? refusal("git push", `push.default=${pushDefault} sends ${repository.branch} to the upstream branch ${repository.upstream}`) : null;
  }
  return unverifiable("git push", `push.default=${pushDefault} can push branches other than the current one`);
}

function checkPush(git, invocation) {
  if (invocation.viaXargs) return refusal("git push", "arguments supplied by xargs or find -exec");
  const parsed = parsePushArguments(git.args);
  if (parsed.forbidden) return refusal("git push", parsed.forbidden);
  const refspecs = parsed.positionals.slice(1);
  const verdicts = refspecs.map((spec) => judgeRefspec(spec.text));
  const forbidden = verdicts.find((verdict) => verdict.forbidden);
  if (forbidden) return refusal("git push", forbidden.forbidden);
  const unclear = parsed.unverifiable ?? verdicts.find((verdict) => verdict.unverifiable)?.unverifiable;
  if (unclear) return unverifiable("git push", unclear);
  const needsBranch = verdicts.some((verdict) => verdict.currentBranch) || (refspecs.length === 0 && !parsed.tags);
  return needsBranch ? checkCurrentBranch(git, refspecs.length > 0, invocation) : null;
}

function isGhPrMerge(words) {
  const positionals = [];
  for (let i = 1; i < words.length && positionals.length < 2; i++) {
    const token = words[i].text;
    if (!token.startsWith("-")) positionals.push(token);
    else if (token === "-R" || token === "--repo") i++;
  }
  return positionals[0] === "pr" && positionals[1] === "merge";
}

function runGit(r, invocation) {
  const { report } = invocation;
  const git = parseGit(r.words);
  const hasPushWord = r.words.some((word) => word.text === "push");
  if (git.unknownOption || git.subcommand?.expands) {
    if (hasPushWord || git.subcommand?.expands) {
      report.mention ||= hasPushWord;
      report.opaque.push("git was invoked with an option or subcommand the guard does not understand");
    }
    return;
  }
  if (git.configs.some((config) => /^alias\./i.test(config) && /push|!/.test(config))) {
    report.mention = true;
    report.opaque.push("a git alias set with -c could run a push");
  }
  if (git.subcommand?.text !== "push") return;
  report.mention = true;
  report.unsafe ??= checkPush(git, invocation);
}

function runWords(words, ctx) {
  walkEntry({ kind: "command", words, subs: [], heredocs: [], hereStrings: [] }, ctx, false);
}

function scanEmbedded(words, ctx) {
  const embedded = { ...ctx, indirect: true };
  for (let k = 0; k < words.length; k++) {
    const text = words[k].text;
    if (k > 0 && ["git", "gh"].includes(baseName(text))) {
      runWords(words.slice(k), embedded);
      return;
    }
    if (/\s/.test(text) && PUSH_TEXT.test(text)) walkText(text.replace(ENV_ASSIGNMENT, ""), embedded);
  }
}

function walkText(text, ctx) {
  if (ctx.depth >= MAX_NESTING) {
    ctx.report.opaque.push("scripts nested too deeply to follow");
    ctx.report.mention ||= PUSH_TEXT.test(text);
    return;
  }
  walkEntries(parseScript(text).entries, { ...ctx, depth: ctx.depth + 1 });
}

function runResolved(r, entry, ctx, feeds) {
  const { report } = ctx;
  const raw = rawText(entry.words);
  const invocation = { ...ctx, viaXargs: ctx.viaXargs || r.viaXargs, gitEnv: ctx.gitEnv || r.gitEnv, dir: r.chdir ? null : ctx.dir };
  const dataOnly = r.kind === "data" || r.kind === "git" || r.kind === "gh" || r.kind === "empty";
  const bodiesAreScripts = feeds || !dataOnly;
  if (bodiesAreScripts) {
    for (const heredoc of entry.heredocs) walkText(heredoc.body, invocation);
    for (const word of entry.hereStrings) walkText(word.text, invocation);
  } else {
    for (const heredoc of entry.heredocs) if (!heredoc.quoted) for (const script of expansionsIn(heredoc.body)) walkEntries(script, { ...ctx });
  }
  if (r.kind === "script") return walkText(r.text, invocation);
  if (r.kind === "opaque" || r.kind === "empty") {
    if (r.kind === "opaque") report.opaque.push(r.reason);
    report.mention ||= PUSH_TEXT.test(raw);
  } else if (r.kind === "git") runGit(r, invocation);
  else if (r.kind === "gh") {
    if (isGhPrMerge(r.words)) {
      report.mention = true;
      report.unsafe ??= refusal("gh pr merge");
    }
  } else if (r.kind === "cd") ctx.dir = nextDirectory(r, ctx);
  else if (r.kind === "find") {
    r.words.forEach((word, k) => {
      if (!/^-(exec|execdir|ok|okdir)$/.test(word.text)) return;
      const end = r.words.findIndex((other, index) => index > k && (other.text === ";" || other.text === "+"));
      runWords(r.words.slice(k + 1, end === -1 ? undefined : end), { ...invocation, viaXargs: true });
    });
  } else if (r.kind === "data") {
    if (feeds) walkText(rawText(r.words.slice(1)), invocation);
  } else {
    report.mention ||= PUSH_TEXT.test(raw);
    scanEmbedded(entry.words, invocation);
  }
}

function feedsStdinToInterpreter(entry) {
  if (entry.kind !== "command") return false;
  const r = resolveCommand(entry.words);
  const first = entry.words.find((word) => !ENV_ASSIGNMENT.test(word.text));
  return r.kind === "stdin-shell" || STDIN_INTERPRETERS.has(r.name) || STDIN_INTERPRETERS.has(baseName(first?.text));
}

function walkEntry(entry, ctx, feeds) {
  if (entry.kind === "subshell") return walkEntries(entry.body, { ...ctx });
  for (const sub of entry.subs) walkEntries(sub, { ...ctx });
  runResolved(resolveCommand(entry.words), entry, ctx, feeds);
}

function walkPipeline(stages, ctx) {
  const isolated = stages.length > 1 || stages.at(-1).sep === "&";
  const interpreters = stages.map(feedsStdinToInterpreter);
  stages.forEach((stage, index) => walkEntry(stage, isolated ? { ...ctx } : ctx, interpreters.slice(index + 1).some(Boolean)));
}

function walkEntries(entries, ctx) {
  for (let start = 0; start < entries.length; ) {
    let end = start;
    while (end + 1 < entries.length && entries[end].sep === "|") end++;
    walkPipeline(entries.slice(start, end + 1), ctx);
    start = end + 1;
  }
}

function mentionsNothingRunnable(command) {
  return !/push|merge/.test(command.replace(/\\\n/g, "").replace(/['"\\]/g, "")) && !command.includes("$'");
}

export function forbiddenPush(command, { cwd = process.cwd(), inspect = inspectRepository } = {}) {
  if (typeof command !== "string" || mentionsNothingRunnable(command)) return null;
  const report = { unsafe: null, opaque: [], mention: false };
  try {
    walkText(command, { dir: cwd, depth: 0, report, inspect, viaXargs: false, indirect: false, gitEnv: false });
  } catch {
    return PUSH_TEXT.test(command) ? unverifiable("git push", "the command could not be parsed") : null;
  }
  if (report.unsafe) return report.unsafe;
  return report.mention && report.opaque.length ? unverifiable("git push", report.opaque[0]) : null;
}
