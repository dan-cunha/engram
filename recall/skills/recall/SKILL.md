---
name: recall
description: Use when the user wants to find, review, or resume a past Claude Code conversation — triggered by 'recall', 'find that session', 'what was I working on', or 'resume where I left off'
allowed-tools: Read, Bash, AskUserQuestion
---

# Recall — Conversation Retrieval

Find past Claude Code conversations by keyword, time, files touched, or tools used. Summarize what happened, extract specific info, or resume the session.

## Rules

- **Search**: ONLY use `${CLAUDE_PLUGIN_ROOT}/bin/recall-search` for searching. Never use find/grep/ls on the projects directory directly.
- **Summarize**: ONLY use `${CLAUDE_PLUGIN_ROOT}/bin/recall-search --summary <session_id>` to digest a session. This emits a compact per-turn JSON (~2-5% of raw size) and is almost always enough.
- **Read raw JSONL only when the summary is insufficient**: use the `Read` tool (with `offset`/`limit`) or `grep -n` in Bash to fetch specific excerpts. Auto-allowed, never prompts.
- **NEVER** pipe JSONL files through `cat`, `python3`, `awk`, `jq`, or other shell parsers. The helper script handles parsing.

## Workflow

### 1. Parse Intent

Extract search parameters from the user's natural language:

| Signal | Flag |
|--------|------|
| Time ("yesterday", "last week", "2 days ago") | `--since 1d`, `--since 1w`, `--since 2d` |
| Topic keywords in user's prompts | positional args |
| Topic keywords likely in *Claude's* responses | `--deep` (broadens search to assistant text) |
| File references ("SKILL.md", "orders-api") | `--file <pattern>` |
| Tool references ("when I was editing", "bash session") | `--tool <name>` |
| Project scope ("in the orders-api repo") | `--project <pattern>` |

If invoked as bare `/recall` with no context, ask: **"What are you looking for?"**

### 2. Search

```bash
${CLAUDE_PLUGIN_ROOT}/bin/recall-search [keywords] [--since <dur>] [--before <date>] \
  [--file <pat>] [--tool <name>] [--project <pat>] [--limit <n>] [--deep]
```

Returns a JSON array of sessions with metadata: timestamps, `user_turn_count` (real human turns) + `turn_count` (legacy, inflated by tool results), tools used, files touched, user message previews, token totals, skills invoked.

### 3. Present Results

- **1 match** → Show summary, proceed to step 4.
- **0 matches** → Suggest broadening: remove time filter, try `--deep`, drop filters one at a time.
- **2+ matches** → Numbered list:

```
1. [2026-03-10 14:30] 23 min, 15 turns — "fix the validation bug in orders-api..."
2. [2026-03-09 09:15] 45 min, 30 turns — "review PR 830 for orders-api..."
3. [2026-03-08 16:00]  8 min,  5 turns — "update SKILL.md references..."
```

Ask the user to pick one (or refine the search).

### 4. Act

Present options explicitly:

> What would you like to do with this session?
> - **a) Summarize** — condensed summary of what happened
> - **b) Resume** — continue where it left off
> - **c) Extract** — pull out specific information

Wait for the user to choose before proceeding.

**a) Summarize** — Run:

```bash
${CLAUDE_PLUGIN_ROOT}/bin/recall-search --summary <session_id>
```

The output is a compact per-turn breakdown: `{turn_index, timestamp, role, text_preview, truncated, tools: [{name, key_input, result_status, result_size}], files}`. That's almost always enough to produce:
- What was being worked on
- Key decisions made
- Files changed
- Outcomes / where it left off
- Open threads or unfinished work

Only reach for the raw JSONL if `truncated: true` on a turn the user cares about, or they ask for something the summary doesn't expose.

**b) Resume** — Give the exact command: `claude --resume <session_id>`

**c) Extract** — User asks for something specific ("what error did I see?", "what command fixed it?", "what did we decide about X?").
- Start with `--summary` — 80% of extractions are answerable from the turn-level `text_preview` + `tools` list.
- If the summary points to a specific turn or tool call but the preview is truncated, `grep -n` the raw JSONL for the relevant token (error string, command, decision keyword) and `Read` with `offset`/`limit` for surrounding context.

### Retrospective mining (across multiple sessions)

When the goal is to mine *patterns* across past work — how a problem was troubleshot, recurring friction, repeatable-tooling candidates, a sprint/UAT retrospective — rather than recall one conversation:

1. **Gather** the relevant sessions: search by topic / `--since` / `--project`. Add `--deep` so topics that live in Claude's replies (not just the user's prompts) still match.
2. **Skeletonize** each match with `--summary`. The per-turn output — user prompts, the tool sequence with `key_input` + `result_status`, files touched — *is* the conversation skeleton: compact enough to read several in one pass and reason over directly.
3. **Synthesize** across them: what worked, where the friction was, what's worth turning into tooling. Reach for raw JSONL (`Read` with `offset`/`limit`) only for a specific turn `--summary` marks `truncated` where you need the verbatim text (an exact prompt or error string).

For auditing *one* session rather than mining many — whether a claim of success was actually verified — use `--ledger` and the `reflect` skill. `--summary` is the wrong instrument there: it clips assistant text at 400 chars, which is where claims live, and reduces a tool result to `ok`, which cannot tell a green suite from a red one.

## When to read raw JSONL

Prefer `--summary`. Reach for raw only when:
- A turn of interest is `truncated: true` and you need the full text.
- The user wants an exact quote, full error trace, or full tool-result body.
- Searching for a substring whose context isn't in the summary (e.g. text inside a tool_result that `--summary` only counts by size).

When you do read raw, use `grep -n` first to locate, then `Read` with `offset`/`limit` for surrounding lines. Do not read the whole file.

## Key Details

- Script: `${CLAUDE_PLUGIN_ROOT}/bin/recall-search` (Python 3.9+, stdlib only).
- Projects-dir precedence: `$CLAUDE_CONFIG_DIR/projects` → `~/.claude/projects` → first `~/.config/claude-code/*/projects` containing any `*.jsonl`.
- Skips files under any `subagents/` directory (those are spawned-agent transcripts).
- Emits a session only when it has ≥1 real human turn and ≥1 assistant reply.
- `user_turn_count` is the real human turn count. `turn_count` is the legacy inflated value (includes tool-result deliveries) — kept for backward compatibility.
- `--deep` extends keyword matching to assistant text. Off by default to avoid flooding hit counts.
- Results sorted by `started` desc.
- The `session_id` in results is the UUID used by `claude --resume`.
