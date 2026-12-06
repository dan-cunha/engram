# engram record model

Two stores, both **local-only (gitignored)** — nothing leaves the machine:

- **Global** `~/.claude/engram/` — records that apply everywhere.
- **Project** `<repo>/.engram/` — records for this repo, plus `config.json` and `stash/` (dormant torches — not records). A linked worktree uses its main checkout's store. When `save.mjs` creates this directory inside a git repo it adds `.engram/` to that repo root's `.gitignore` (unless a line already ignores it). `ENGRAM_ROOT`, when set, redirects the project store to `$ENGRAM_ROOT/.engram`.

Native auto-memory is disabled (`autoMemoryEnabled: false`) so there is never a second, competing store.

## Records

Each store holds plain files `<slug>.md` and one `INDEX.md`.

```
---
name: <kebab-slug>     # = filename stem
type: <optional>
---
<one-line summary>
<body>
```

Body line 1 is the one-line summary. `INDEX.md` has one line per record: `- [<name>] <summary>`. If `INDEX.md` is missing the loader generates it from the records.

## Loading

The SessionStart hook (`loader/loader.mjs`) prints `# engram`, then the global index under `## global` and the project index under `## project`. Each section is that index's `- [name] summary` lines, whole; other text in `INDEX.md` is not printed, and `save.mjs` rewrites `INDEX.md` to those lines only. A store with no records gets no section, and when both are empty there is no `# engram` block. There is no token budget and no expiry. Claude Code cuts session-start text at 10,000 characters, which is the real ceiling.

Old `history/`, `PENDING` and `loader.log.json` files are left on disk unread.

## Write path

The only write path is the `engram:capture` skill (`skills/capture/SKILL.md`):

1. Check the indexes for a duplicate.
2. Propose once: a new record, or a replacement (`--replace`) of the existing record on the same fact. Wait for the user's yes.
3. Run `skills/capture/save.mjs --scope global|project --name <slug> [--type <type>] [--replace]`, body on stdin. `--remove` deletes a record and its index line.

`prune.md` (beside the skill) is read only when the user asks to prune.

`hooks/guard.mjs` asks before any other write to a store — Write, Edit, `apply_patch`, Bash and exec alike — and lets the plain `save.mjs` invocation through. It is a best-effort guard, not a sandbox; it does not authenticate the user's consent.
