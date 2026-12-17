#!/usr/bin/env node
// PreToolUse hook for one chain generation, registered per run through `claude --settings`.
// argv: <runDir> <generation> <cut-tokens>. Any failure allows the tool call.
import { readFileSync, existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { lastContextTokensOfFile } from "../lib/context-tokens.mjs";
import { execCwd } from "../lib/run-cwd.mjs";
import { movedIsNone } from "../lib/torch-moved.mjs";
import { nextStart } from "../lib/next-parser.mjs";
import { isBlockedNext, isClosedNext } from "../lib/chain-torch.mjs";
import { forbiddenPush } from "../lib/push-guard.mjs";
import { torchPath, readRunJson, isCutTold, markCutTold } from "../lib/run-layout.mjs";

const READ_TOOLS = new Set(["Read", "Glob", "Grep"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);
const BASH_PREFIXES = ["torch fit", "torch draft", "torch --draft", "torch torch --draft", "git add", "git commit", "git status", "git diff", "git log", "cat ", "ls ", "pgrep "];

const TORCH_BINARY_DRAFT = /^(?:"[^"]*\/bin\/torch"|[^\s"']*\/bin\/torch)\s+(?:torch\s+--draft|draft)(?:\s|$)/;
const READ_ONLY_COMMAND = /^(?:grep|rg|head|tail|wc)(?:\s|$)/;
const SED_QUIET = /^sed\s+-[a-zA-Z]*n[a-zA-Z]*(?:\s|$)/;
const SED_IN_PLACE = /\s(?:-[a-zA-Z]*i|--in-place)/;
const LEADING_CD = /^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|<>`$()"']+)\s+&&\s+/;

const SHELL_OPERATOR = /;|&&|\|\||\||\n|`|\$\(/;

const WARNING_MARGIN = 10_000;

const k = (n) => `${Math.round(n / 1000)}k`;

function isReadOnlyShell(command) {
  if (command.includes(">")) return false;
  if (SED_QUIET.test(command)) return !SED_IN_PLACE.test(command);
  return READ_ONLY_COMMAND.test(command);
}

function isHandoffWrite(filePath, torch, cwd, runDir) {
  if (typeof filePath !== "string") return false;
  const target = resolve(filePath);
  return target === torch || [cwd, runDir].some((base) => target.startsWith(join(resolve(base), "notes") + sep));
}

function isHandoffCall({ tool_name, tool_input }, torch, cwd, runDir) {
  if (READ_TOOLS.has(tool_name)) return true;
  if (WRITE_TOOLS.has(tool_name)) return isHandoffWrite(tool_input?.file_path, torch, cwd, runDir);
  if (tool_name === "Bash") {
    const command = String(tool_input?.command ?? "").trim().replace(LEADING_CD, "");
    if (SHELL_OPERATOR.test(command)) return false;
    return BASH_PREFIXES.some((prefix) => command.startsWith(prefix)) || TORCH_BINARY_DRAFT.test(command) || isReadOnlyShell(command);
  }
  return false;
}

function denyReason({ runDir, generation, tokens, cut, torch, sessionId }) {
  const header = `chain: context ${k(tokens)} ≥ cut ${k(cut)}.`;
  if (isCutTold(runDir, generation)) return `${header} Hand off: write the torch to ${torch}; only the allowed hand-off calls from the earlier notice run.`;
  markCutTold(runDir, generation);
  return `${header} Hand off now: file results in notes/*.md, run torch:prepare (normal mode; \`torch draft --session ${sessionId}\`), then Write the torch to ${torch}. Until that file exists only Read/Glob/Grep, Write or Edit to the torch or to notes/, \`torch draft\`, git add/commit/status/diff/log, cat, ls, pgrep, and read-only grep/rg/head/tail/wc/sed -n (optionally after a leading \`cd <path> &&\`) are allowed.`;
}

function isUnmovedTorch({ tool_name, tool_input }, torch) {
  if (tool_name !== "Write" || typeof tool_input?.file_path !== "string" || resolve(tool_input.file_path) !== torch) return false;
  const body = String(tool_input.content ?? "");
  const next = nextStart(body);
  return movedIsNone(body) && !isBlockedNext(next) && !isClosedNext(next);
}

export function decide({ runDir, generation, cut, input }) {
  const pushRefusal = input.tool_name === "Bash" ? forbiddenPush(input.tool_input?.command, { cwd: input.cwd ?? undefined }) : null;
  if (pushRefusal) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: pushRefusal } };
  const torch = torchPath(runDir, generation);
  if (!(cut > 0) || existsSync(torch)) return null;
  const tokens = lastContextTokensOfFile(input.transcript_path);
  if (tokens === null) return null;
  if (tokens < cut - WARNING_MARGIN) {
    if (!isUnmovedTorch(input, torch)) return null;
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `chain: context ${k(tokens)} is below the cut at ${k(cut)} and this torch's Moved is none. Keep working on Next in this context; hand off once a Done-when clause moves, at the cut, or with a BLOCKED: or CLOSED: Next.`,
      },
    };
  }
  if (tokens < cut) {
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext: `chain: context ${k(tokens)} is within ${k(WARNING_MARGIN)} of the cut at ${k(cut)}. Wrap up: file results in notes/*.md and prepare the torch before the cut.`,
      },
    };
  }
  const cwd = execCwd(readRunJson(runDir));
  if (isHandoffCall(input, torch, cwd, runDir)) return null;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: denyReason({ runDir, generation, tokens, cut, torch, sessionId: input.session_id }),
    },
  };
}

export function main() {
  try {
    const [runDir, generation, cut] = process.argv.slice(2);
    const input = JSON.parse(readFileSync(0, "utf8"));
    const verdict = decide({ runDir, generation, cut: Number(cut), input });
    if (verdict) console.log(JSON.stringify(verdict));
  } catch {}
}

if (invokedDirectly(import.meta.url)) main();
