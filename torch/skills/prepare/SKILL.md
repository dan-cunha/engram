---
name: prepare
description: Distill this session into a torch — the barest-minimum handoff a cold session needs to resume. Use when wrapping up, before `/clear`, at a handoff point, or when the user says "prepare a torch", "make a handoff", "wrap this up", "hand off", "/torch:prepare". Say "goal" for a torch shaped as a `/goal` condition; a trap can be forked into its own standalone torch for a parallel session, or promoted, when the user asks. Every carried trap is audited each handoff and dropped unless it still earns its seat — no auto-promotion, no question asked. In-session only (the distill reads the transcript). Emits an inline torch to paste into the next session. Never stashes or saves memory unasked.
---

# torch prepare

Distill the session into a **torch**: the barest-minimum artifact a cold session needs to resume — forward-only, no history. In-session only. **Emit inline for paste-carry; nothing reaches disk without a gate** — the one exception is the pend step in `/torch:torch`.

When starting or running a chain (needs the chain plugin), the torch is written with the Write tool to the run-dir path the chain skill or chain hook names, and nothing is stashed. A generation's hand-off also carries `## Moved` and `## Beliefs` ([references/chain-mode.md](references/chain-mode.md)).

## Step 0 — `"${CLAUDE_PLUGIN_ROOT}/bin/torch" torch --draft`

Run it first, from the repo you worked in. It owns the deterministic half, so nothing below asks you to derive what it printed:

````
"${CLAUDE_PLUGIN_ROOT}/bin/torch" torch --draft            # --session <id|prefix> only outside Claude Code (inside it, $CLAUDE_CODE_SESSION_ID picks the transcript)
````

**stdout** is the skeleton: `## Where`, the `## Plan` pointer, and the prior torch's traps **already carried forward and already incremented**. **stderr** carries one audit line per carried trap, `note:` lines, the plan file's headings verbatim, and how many of the 3500 characters are left.

Never re-derive or overwrite a filled field from memory, and **never re-count a trap** — the draft read the count out of this session's transcript and bumped it. Each `note:` names a field it could not derive (no git repo, review lookup failed, no test command ran): fill that one by hand or drop it.

Yours: **the goal line and `## Next`**, the trap audit and any new traps, plus any `## Plan` step text copied **verbatim** out of the stderr headings — a paraphrased step drifts the plan across handoffs.

## Inputs — this session + the prior torch's `## Next`

The prior torch, if one was resumed this session, is already in the transcript (`"${CLAUDE_PLUGIN_ROOT}/bin/torch" resume <slug>` printed it). If one exists for this thread but was not resumed, fetch it the same way.

Forward-only: from its `## Next`, **drop** done items, **keep** still-open, **add** new. There is no backward Log to re-read — you compress *to* the lean shape, you don't accrete.

## Pointer discipline — distill only what has no durable home

Anything already on disk — a plan file, ADR, spec, engram record (if the engram plugin is installed), the repo itself — crosses as a **pointer**, never a re-narration. Re-narration is most of a bloated torch.

Spend tokens only on what cannot be pointed at: **what broke, what was tried and failed, what is unresolved, and decisions made in conversation that were never written down.** That is the irreducible floor. Expected shape is mostly pointers with a small distilled residue: a session with good artifacts can land at three lines, a messy debugging session with none will not, and should not.

With a plan file in play, the plan pointer carries the position — no restatement of what the step produced. A step that needs changing gets the plan file edited, and the torch points at the edit.

## The torch shape — four sections, no Log

````
# <one-line goal>

## Plan    pre-filled pointer — you add the step text verbatim; absent when no plan file drove the work
## Next    single imperative next action (may be 2–3 steps of one move)
## Where   pre-filled by the draft — fill or drop only the fields its notes flagged
## Traps   pre-filled by the draft — you audit each and add the new; omit if none
````

Sections are a **ceiling, not a quota**. Target the lean end (~a few hundred tokens); a history-laden torch that re-narrates the session is the anti-example.

## `## State` is off by default

`Next` says what to do and `Where` says from what — between them, you-are-here is almost always implied, and a State line that restates them is the cheapest thing to cut. The draft does not print one.

Add `## State` only when a cold session would be **wrong** without it: a half-applied change, a non-obvious position no pointer reaches. When you do add it, it is *you-are-here* phrased so the next session **re-derives** it (principle 6 — never cache derived status). Bad: `tests 18/18 green`. Good: `tests via node --test tests/*.test.mjs — last recorded 18/18, re-run to confirm`. Any concrete count, status, or "X is done" gets rewritten to a derive-via-X pointer. Cross-link durable records with `[[name]]`.

## The cap — 3500 characters, measured, not estimated

**Every torch is hard-capped at `config.prepare.max_torch_chars` (default 3500)** — per torch, not per prepare. It is a ceiling for the worst session, not a target.

The draft's last stderr line says how much is left **and whether to measure**. Follow it: a `skip` verdict means the headroom (`config.prepare.fit_check_headroom_chars`, default 1200) is wider than any half you'd write, so `"${CLAUDE_PLUGIN_ROOT}/bin/torch" fit` is a wasted call — emit. A `measure` verdict means the deterministic half already ate the budget:

````
"${CLAUDE_PLUGIN_ROOT}/bin/torch" fit <<'TORCH'
<the torch, exactly as it will be emitted>
TORCH
````

Measure too when no draft ran, or when your half visibly overran the headroom the draft quoted. Exit 0 prints `fit: <n>/3500 chars — ok`. Exit 1 means over: **recompress and re-measure, never truncate** — a hard cut severs a section mid-line and the next session inherits a lie. Collapsing re-narration into pointers is where the bulk always is. Still over after one recompress? Follow the shed order in [references/cap.md](references/cap.md).

`"${CLAUDE_PLUGIN_ROOT}/bin/torch" stash` enforces the same cap and refuses an over-cap body, so a torch that fits inline also stashes.

## Traps — the only memory that crosses the boundary

Each trap carries a **stable model-assigned id + a survival count**, inline and low-weight, e.g. `- [glob·N] tests via node --test tests/*.test.mjs — a bare dir arg mis-parses`.

The draft does the arithmetic. Yours is the audit: a carried trap is **dropped by default** and kept only when it passes all four. Write `## Next` first — the audit is judged against it.

- **unresolved** — nothing this session fixed or retired it
- **still true** — a claim about state you doubt gets re-checked with one cheap command, not carried on faith
- **bears on `## Next`** — the next session will hit it doing that action, in that repo or subsystem; a trap for work this torch no longer points at is dropped
- **no durable home** — no engram record (if the engram plugin is installed), skill, CLAUDE.md, or the code itself already says it

A kept trap stays exactly as the draft printed it. A new trap goes in at `·0` with a short stable id, under the same four tests.

The **same counter on `## Next`** reads as **rot**, not promotion: a next-action deferred across several torches is a nudge that it's stuck, not something to persist.

## Promotion — user-initiated only, never a question

Traps never auto-promote and never trigger a question, no matter how high the survival count climbs. Never propose promoting one, never use `AskUserQuestion` for this, never spontaneously flag a count as high. The confirm line's `dropped` list is what lets the user catch a drop worth promoting.

When the user explicitly asks to promote or fork a trap, read **[references/promotion.md](references/promotion.md)** and route it, then drop it from `## Traps` the same turn.

## Goal mode

**Trigger = the literal word "goal" in the user's message this turn. Nothing else.** Not "what's the goal here", not a goal line you distilled yourself — their word, this turn. When it fires, read **[references/goal-mode.md](references/goal-mode.md)** and follow it instead of the emit rules below.

## Emit — inline text only, except the chain write above.

The torch is **text**. Print it as a fenced block in your reply for the user to copy/paste after `/clear` (the torch *is* the resume prompt). **That fenced block is the entire output of prepare.** Prepare calls **no tool to emit** — no `"${CLAUDE_PLUGIN_ROOT}/bin/torch" stash`, no `engram:capture` save, no file write outside the chain path — except the pend step in `/torch:torch`. (`"${CLAUDE_PLUGIN_ROOT}/bin/torch" fit` is a measurement, not an emit.)

**A torch is always the last thing in its message — nothing follows it.** Not a question, not a tool call, not a closing remark, not a note about what you just promoted. It is the artifact the user scrolls back to, so anything printed after it pushes it out of reach. Every gate, edit, commit, and one-line confirmation happens *before* the fenced block. If new work turns up after a torch is emitted, the torch is stale: redo it and emit the new one last.

**One torch per message** — `/copy` takes the whole reply, so a message carrying two cannot be copied into either. Forks are the only way to get more than one; the manifest rules for that case are in [references/promotion.md](references/promotion.md).

**Stash trigger = the literal word "stash". Nothing else.** Run `"${CLAUDE_PLUGIN_ROOT}/bin/torch" stash` in exactly one case: the user's message **this turn contains the word "stash"**. Not "prepare a torch", not "make a handoff", not "for next session", not "save it", not "wrap this up". Only the word "stash".

When it does fire, run it *before* the inline emit so the fenced block stays last: `"${CLAUDE_PLUGIN_ROOT}/bin/torch" stash --yes "<body>"` (it refuses without `--yes` — this exact mistake keeps happening). Title auto-derives from the `# <goal>` line (`--title`/`--name` to override). A stash is a light disk file under `<config>/torch/saved/<project folder>/`, counted (never titled) in the session-start open-threads line; `"${CLAUDE_PLUGIN_ROOT}/bin/torch" resume` lists stashes, and `"${CLAUDE_PLUGIN_ROOT}/bin/torch" resume <slug>` injects and atomically pops one.

## Confirm — before the torch, never after it

Confirm in one line, in the message that precedes or opens with it — never in a torch-only message. The torch was emitted inline (the default, and near-always the answer). Only report "stashed as `<slug>`" if the user said the word "stash" this turn and you ran `"${CLAUDE_PLUGIN_ROOT}/bin/torch" stash --yes`. Note every trap the audit dropped (`dropped [id] — <which test it failed>`), any promotion that landed (`promoted [id] → <home>`), any trap forked (`forked [id] → torch <n>`), and anything the cap forced you to shed. Don't narrate the distillation.

