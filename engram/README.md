# engram

Memory, learning, and handoffs that survive `/clear` across sessions — on native Claude Code primitives, with none of OpenWolf's bloat. Memory is plain record files with one index per store, printed whole at session start; records are written only through the `engram:capture` skill, after the user's yes.

## Principles (anti-bloat)

1. **Say it once.** One record per fact, one index line per record, one write path for records.
2. **Keep the index short.** Session start prints both indexes whole, and Claude Code cuts session-start text at 10,000 characters. That is the real ceiling.
3. **Capture by exception, not mandate.** A memory is proposed at a real landmine, saved only after the user's yes — never auto-logged on every edit.
4. **Plain files you can read and delete.** Records are markdown; `prune.md` (read only when the user asks to prune) walks the removal.
5. **Never cache derived status.** State is computed from source-of-truth at read; no status flag is written and later trusted.

## Architecture

Files + Claude Code hooks + a `engram` CLI. Two **local-only (gitignored)** memory stores, each holding plain record files `<slug>.md` and one `INDEX.md`:

- **Global** `~/.claude/engram/` — records that apply everywhere.
- **Project** `<repo>/.engram/` — records for this repo (a linked worktree uses its main checkout's store), and `config.json`. `save.mjs` adds `.engram/` to the repo's `.gitignore` when it creates the directory.

Stashed torches are in neither store: torch keeps them in `<config>/torch/saved/<project folder name>-<path hash>/`.

One **SessionStart** hook, `loader/loader.mjs`, is the memory loader: it prints `# engram`, then each store's index under a heading that names the record folder, `## global — <absolute folder>/<name>.md; open if its line is relevant` and the same form for `## project`: each section is that index's `- [name] summary` lines, whole, with no token budget and no expiry. Other text in `INDEX.md` is not printed, and `save.mjs` rewrites `INDEX.md` to those lines only. A missing `INDEX.md` is generated from the records. A store with no records gets no section, and when both are empty there is no `# engram` block. Claude Code cuts session-start text at 10,000 characters, which is the real ceiling. The torch plugin owns the non-memory SessionStart part: its `hooks/session-handoff.mjs` carries the open-threads count line, the pending torch on `clear`, and auto-torch arming, and its `hooks/torch-autoclear.mjs` types `/clear` for auto-/clear. The torch plugin installs with engram, so torch pickup on `/clear` and auto-/clear come with it. The loader and torch's handoff hook run in parallel, so their output arrives as separate context blocks in no fixed order.

One **write path for records**: the `engram:capture` skill. It checks the indexes for a duplicate, proposes a new record or a replacement once, waits for the user's yes, then runs `skills/capture/save.mjs`. `hooks/guard.mjs` is a Claude Code `PreToolUse` hook that asks before any other write to a store (Write, Edit, `apply_patch`, Bash and exec alike) and lets the plain `save.mjs` invocation through.

To install engram, see [INSTALL.md](INSTALL.md).

## CLI

`engram --help` lists every command and its flags.

## Skills

| Skill | Invocation | Does |
|---|---|---|
| `capture` | model, or `/engram:capture` | propose a record at a real landmine, check the indexes for a duplicate first, and save it with `skills/capture/save.mjs` after the user's yes (`--remove` deletes one) |
