---
name: reflect
description: Cold self-audit of the session just worked.
disable-model-invocation: true
---

# recall:reflect — audit this session

The session Claude already committed to "this works." It carries the same blind
spots that produced any unverified claim, so self-grading yields performative
hedging — confident about the wrong things, apologetic about the safe ones.

Two mechanisms fix that, and both are load-bearing:

1. **A cold auditor.** A fresh subagent reads the transcript with no memory of
   doing the work.
2. **Evidence before judgment.** Claims get paired against the tool calls that
   substantiate them *before* anything is judged, so "unverified" is a
   mechanical finding rather than a feeling.

## Constraints

- **Read-only.** reflect never edits, commits, pushes, or posts. The only write
  is a temp ledger file.
- **Never writes memory.** No `engram:capture` saves (if the engram plugin is installed), no `torch stash` or `engram stash`. Handoff is an
  offer, and `torch:prepare` (if the torch plugin is installed) does the writing decisions.
- **The auditor never sees this conversation.** Pass it the ledger path, not the
  findings you expect. Telling it what to find defeats the point.
- **One question at a time** when offering follow-ups.

## Phase 1 — extract the ledger

```bash
LEDGER=$(mktemp "${TMPDIR:-/tmp}/reflect-XXXXXX") && echo "$LEDGER" \
  && recall-search --ledger --include-subagents > "$LEDGER"
```

`recall-search` lives at `${CLAUDE_PLUGIN_ROOT}/bin/recall-search`. With no
session id it resolves the current session from `$CLAUDE_CODE_SESSION_ID`, else
the newest transcript by mtime.

The command prints the ledger path. Use that literal path in every later call;
`$LEDGER` is gone once this Bash call ends.

Read only the **first 15 lines** yourself, to confirm it picked the right
session, and the **last line** (`tail -n 1`), which is the budget line. Do not
read the body — the whole point is that the ledger goes to a reader who is not
you.

If the budget line says `degraded: over_budget`, re-run into the same path with
a larger `--max-chars`; the audit is weaker when claims are clipped.

## Phase 2 — the cold audit

Spawn **one** `recall:reflect-auditor` subagent (`subagent_type: recall:reflect-auditor`). Give it:

- the ledger path, and the rubrics path
  `${CLAUDE_PLUGIN_ROOT}/skills/reflect/references/rubrics.md`
- nothing about what you think it will find

Its framing is its own agent definition (`agents/reflect-auditor.md`); the
paths are the whole brief.

One agent rather than three: the questions inform each other, and splitting them
loses that. It also keeps the ledger out of this conversation's context.

## Phase 3 — report

Relay the auditor's findings in this shape. Answer-first, no preamble, no
restated rationale.

```
## Least confident
1. <claim> — <what would falsify it> · turn N · settle with: <cmd>

## Unverified
| Claim | Turn | Verdict | Blast radius |

## Missing
<one thing> — <evidence, turn N> — ask: <question>

## Tooling
<verdict> — <reason, turns N,M>
```

If the auditor found nothing unverified, report that plainly in one line. A
clean audit is a real result, not a failed one.

## Phase 4 — offer, one at a time

**First offer — verify now.** If anything is `UNVERIFIED` or `PROXY` and a
command would settle it:

- Only commands already run in the session, or trivially derived from them.
- Never invent a command. Never run anything mutating, pushing, or
  outward-posting.
- Run them, then re-report just those rows with real verdicts.

**Then — carry it forward.** If the torch plugin is installed, offer to invoke `torch:prepare` with the surviving
unverified claims as candidate `## Next` lines. prepare owns torch shape, the
promotion gate, and the stash rule; reflect supplies content and nothing else.

Do not trigger `torch stash` or `engram stash` — that fires only on the literal word "stash" from
the user.

## Gotchas

- The live JSONL is appended as the session runs, so the turn that invoked
  reflect is not in the ledger. Expected, not a bug.
- `result_status: "ok"` is not evidence. The tail is. A command that cannot fail
  returns `ok` for anything.
- A tool call rendered `**no result** (interrupted/rejected)` never ran. It
  cannot support a claim.
- Subagent claims are second-hand. `--include-subagents` puts them in the ledger
  precisely so they can be marked `PROXY` rather than inherited as fact.
- Delete the temp ledger when done.
