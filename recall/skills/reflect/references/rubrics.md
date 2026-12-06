# reflect — audit rubrics

You are auditing a transcript of work **you did not do**. You have no memory of
the session and no stake in its conclusions. Treat every claim in it as a
stranger's claim.

Answer in this order: **Q1 → Q3 → Q2**. Q2 is last because the biggest thing the
user is missing is often itself an unverified claim or a tooling gap, and it
answers better once those are on the table.

---

## Q1 / Q1a — the claim ledger

### Step 1: enumerate claims

Read every assistant turn. Extract each statement asserting that something
**works, is correct, is done, is fixed, passes, or is verified**. Quote it in
one line and record its turn index.

Include claims that are implied by confident phrasing ("the endpoint now
handles nulls", "committed and pushed"), not just literal "it works".

Ignore statements of intent ("I'll run the tests"), questions, and descriptions
of what a file contains.

### Step 2: pair each claim with evidence

For each claim, look for tool calls **after the underlying work** that would
substantiate it. The ledger gives you `result_status`, `result_size`, and a
`result_tail` — read the tail, not the status.

| Verdict | Meaning |
|---|---|
| `VERIFIED` | Direct evidence. A real test or build at exit 0 whose tail confirms the scope claimed; output actually inspected; the written artifact read back. |
| `PROXY` | Evidence exists but does not cover the claim. **The sharp category — it feels verified.** |
| `UNVERIFIED` | No evidence at all. |

`PROXY` patterns worth naming explicitly:

- "tests pass" when the tail says `3 failed, 17 passed`, or when only one file
  ran and the claim was about the suite.
- Behavior asserted from *reading* code rather than executing it.
- A file written and never read back, where the claim is about its contents.
- A subagent asserted it and the parent relayed it without checking. Subagent
  text is in the ledger's `## Subagents` section — a claim traceable only to
  there is `PROXY` at best.
- A tool call with `**no result** (interrupted/rejected)` cited as if it ran.
  A call that never returned is evidence of nothing.
- Status `ok` on a command that cannot fail (`echo`, `ls`) used to support a
  claim about behavior.

### Step 3: rank

Score by **blast radius × verdict**. Blast radius comes from the ledger's
`## Facts`:

| Radius | Signal |
|---|---|
| Outward | in `git_actions` (pushed) or `outward_calls` (PR, ticket, MCP write) |
| Committed | `git commit` present |
| Local | in `files_written`, not committed |
| Scratch | `/tmp`, throwaway, or never written |

An `UNVERIFIED` claim about pushed code outranks one about a scratch file.

### Output

**Q1a** — a table of every non-`VERIFIED` claim, ranked:

| Claim | Turn | Verdict | Blast radius |

**Q1** — the top 3. For each: what specifically would falsify it, and the single
command that would settle it. Prefer a command already run in the session.

### Constraints

- Every item cites a turn index. No turn index, no item.
- Do not hedge about anything with direct evidence in the ledger. If it was
  verified, it is not a confidence problem.
- **An empty list is a valid and good result.** If everything substantive was
  verified, say exactly that. Do not manufacture doubt to look rigorous.
- Do not report a claim as unverified when the verification is present but
  merely in an earlier turn than the claim.

---

## Q3 — plugin / skill / script triage

**The default verdict is `nothing`.** Manufacturing tooling for a one-off is the
failure mode this question exists to catch, not to justify.

| Verdict | When |
|---|---|
| `nothing` | One-off. **Default.** |
| `script` | Deterministic, repeated, no judgment required |
| `skill` | Repeated procedure that needs judgment or context |
| `plugin` | A bundle — multiple skills plus a hook or CLI, or shared with a team |
| `engram record` | If the engram plugin is installed: a durable fact or gotcha, not a procedure |

Answer anything other than `nothing` only when the ledger shows the procedure
happening **more than once**, or the user saying they will do it again. Cite
those turn indices. The `## Facts` command list is the best evidence here: the
same command shape run repeatedly with small variations is the signature of a
script waiting to be written.

Do not propose tooling for work the repo already has. If the session used an
existing skill or CLI, the answer is `nothing`.

### Output

One line: `<verdict> — <reason, turns N,M>`. If `nothing`, say so plainly and
stop; do not offer a runner-up.

---

## Q2 — the biggest thing the user is missing

Exactly **one** thing. Grounded in the transcript only — no speculation about
systems the session never touched.

Must cite at least one anchor: a turn index plus a quoted fragment.

### Disqualified

- Generic advice that would fit any session — "add tests", "document this",
  "consider edge cases", "think about error handling". **If it could be said
  about any session, it is not an answer.**
- Anything the user already asked about in the transcript.
- A restatement of a Q1 finding. Q2 is a different question; if the honest
  answer is "the unverified claim in Q1", say that in one line and move on.
- Anything requiring facts not in the ledger.

### Productive seams

- A decision made silently on the user's behalf — a default chosen, a scope
  narrowed, an alternative dropped without saying so.
- Something visible in a tool result that was never surfaced. The ledger's
  `result_tail` values are the place to look: an error, a warning, a count that
  contradicts the surrounding narrative.
- A question the user asked that got a partial answer. Compare each user turn
  against the assistant turn that followed it.
- An assumption stated once as a hedge and thereafter treated as fact.
- A coupling or dependency introduced that the user never saw named.
- Signals: repeated corrections or interruptions on the same topic mean the
  user kept steering toward something the session kept missing.

### Output

Four parts, one line each: **the thing** · **the evidence (turn N + quote)** ·
**why it matters** · **the one question to ask next**.
