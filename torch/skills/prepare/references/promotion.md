# Promotion and forks

Read this only when the user explicitly asks to promote or fork a trap.

## Placement arbiter (routing)

1. Behavior only relevant inside one workflow that has a skill → **skill**.
2. Else, must it hold even if the engram plugin is absent, or must the team / other machines see it?
   - Yes → **CLAUDE.md** (repo if team+project, `~/.claude` if personal-global — pick by that rule and name the file in the proposed diff).
   - No → **record**, if the engram plugin is installed, through the `engram:capture` skill (otherwise leave the trap in the torch): it checks the indexes for a duplicate, proposes the record once, and saves only after the user's yes. **This is the default bias.**

**Bias against the floor:** CLAUDE.md is loaded whole every session and is team-visible when committed — route there only when SPOF/team genuinely demand it; otherwise prefer the record.

**Say-it-once:** a route may be a MOVE (add to the chosen home, remove any copy elsewhere).

A `record` route is handed to the `engram:capture` skill when the engram plugin is installed — it asks the user before it saves. A **skill** or **CLAUDE.md** route is a proposed edit through that file's own path (repo CLAUDE.md = a team-visible commit — show the diff), never a silent engram write.

Once routed, drop the trap from `## Traps` — something other than the torch now carries it, and torches stay pure transport.

## Fork — the trap that is work, not knowledge

The arbiter routes *knowledge*. Some traps aren't knowledge: they're a loose end that wants its own session. **Fork** spins the trap out as a **complete standalone torch** — its own goal (or `Done when:` condition in goal mode), its own `Next` / `Where` / `Traps` — and drops it from the parent's `## Traps`, exactly like a promotion.

**Forks feed parallel sessions, not a queue.** Assume every torch you emit is pasted into a *different, concurrent* session that will never see the others. So:

- Each torch carries its **own full `Where`**. Cross-references between torches — "see the main torch", "after the parent lands" — are banned; there is no ordering to lean on.
- No fork's condition may depend on another torch completing. If it genuinely does, it isn't a fork — leave it as a trap on the parent.
- If two torches touch the same repo, each names **its own branch or worktree**. If they'd genuinely share one working tree, that collision is a `## Traps` line in **both**.
- The 3500 cap applies to each torch separately, and each stashes separately under its own `--name`.

## Emitting more than one torch

`/copy` copies Claude's **entire last response** (`/copy N` for the Nth-latest), so a message carrying two torches cannot be copied into either one.

- The first message carries the confirm and a **manifest, and no torch at all**: `3 torches — main · [glob] fork · [zone] fork — say "next" for each`.
- Every message after it is **one torch and nothing else**: no preamble, no confirm, no trailing note.

Emit the parent torch first, then forks in manifest order. They are independent, so a user who stops after the first has lost nothing but the forks.
