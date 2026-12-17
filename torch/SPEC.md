# Torch format

A torch is forward-only: no history, pointers instead of re-narration. Written for a session that has none of the prior context.

## Sections

A torch is one `# <one-line goal>` heading followed by these sections, in this order. Every section is optional except `## Next`, and in chain generations also `## Moved`.

- `## Plan` pointer to the plan file that drove the work, with step text copied verbatim from that file's headings. Absent when no plan file drove the work.
- `## Next` single imperative next action (may be 2-3 steps of one move).
- `## Where` repo@branch, clean/dirty and short sha, tracker issue, test command, key paths.
- `## State` off by default. Only when a cold session would be wrong without it; phrased as a derive-via-X pointer, never a cached status.
- `## Moved` required in chain generations, absent otherwise: the Done-when clause this generation advanced, with a pointer to the evidence, or `none`. Below the context cut, the chain hook refuses a torch whose Moved is `none` unless its Next starts with `BLOCKED:`.
- `## Beliefs` chain generations only: `- [id·N] claim — evidence: <pointer> — check: <one command> → <result that keeps it true>`.
- `## Traps` `- [id·N] line`, where N is the count of handoffs the trap survived.

## Next line

The `Next:` line that closes a chat message, written under Lane's `next-action` rule and read by `chain/lib/next-parser.mjs`. `torch:torch` turns it into a torch's `## Next`.

What counts: one line of the message, outside code fences, that starts with `Next` and then one of these. Leading whitespace and `*` characters, in any mix, are skipped first, so `**Next:**` and `* Next:` count and `- Next:`, `> Next:` and `The Next:` do not. `Next` is case-sensitive.

- Plain: `Next`, up to two `*`, `:`. Covers `Next:`, `**Next:**`, `**Next**:`. A space before the colon does not count.
- Torch, 🔦: `Next`, optional whitespace, `🔦`, any text without a colon or a line break, `:`. Covers `Next 🔦 (new session):`, whose `(new session)` is that free text. The free text takes any `*` too, so the up-to-two `*` limit does not apply to this form.
- Torch, paren: `Next`, optional whitespace, `(torch)`, up to two `*`, `:`.

The parser reports a torch form as `torch: true` and a plain form as `torch: false`.

Where: the last such line of the message, found by scanning up from the bottom. It need not be the last line; earlier Next lines are ignored except as parked steps. A line starting, after optional whitespace, with three backticks or three tildes flips a single in-fence flag, and either marker flips it. So `~~~` closes a fence opened by three backticks, and the reverse. Fence lines and the lines while the flag is set are skipped, not read; a fence never closed hides the rest of the message. No message, or no Next line, means no Next.

Question: the Next is a question, and `findNext` returns nothing for it, when the Next line ends in `?` (trailing `*` and whitespace ignored) or any non-empty line below it outside fences does. `lastNextLine` still returns the line.

Parked steps: the Next lines directly above the Next line, oldest first. The walk runs on the message with fence lines and fenced lines already skipped, so a fenced block between two Next lines is passed over and does not stop it. Walking up from the Next line, blank lines are skipped, and each line loses a leading list prefix (optional indentation, then `-` or `*`, then one or more whitespace characters) before it is checked. The first line that is not a Next line stops the walk. A step is the trimmed line with its label kept, such as `Next: a`.

Action text: the line is trimmed; its action drops the label, which is everything from the start through the first `:`, and the spaces and `*` characters right after that colon. The action then ends where the line ends: later lines are never joined to it, a closing `**` stays, and a colon inside the action stays.

Torch: a torch's `## Next` holds the action, never the `Next:` label. `torch:torch` first removes the words `goal` and `stash` from its arguments; they are mode switches. Any text left over is the Next, taken verbatim. With nothing left, it takes the Next line of the most recent message that has one, and only that line has its label dropped (`Next (torch):` counts as a Next line). It then rewords a request into a directive and writes the result as `## Next`; that text need not equal the line's action.

Examples, one per form, as `message` → `action`. `\n` is a line break. `(asks)` marks a Next that is a question. `(parked: ...)` lists the parked steps, oldest first; an example without it has none. `none` means no Next line:

- `Next: run the tests` → `run the tests`
- `**Next:** run the tests` → `run the tests`
- `**Next**: run the tests` → `run the tests`
- `* Next: run the tests` → `run the tests`
- `Next 🔦 (new session): run the tests` → `run the tests`
- `**Next 🔦 (new session):** run the tests` → `run the tests`
- `Next 🔦 fresh start: run the tests` → `run the tests`
- `Next 🔦 ***fresh***: run the tests` → `run the tests`
- `Next (torch): run the tests` → `run the tests`
- `**Next (torch):** run the tests` → `run the tests`
- `Next: one\nSome text\nNext: two` → `two`
- `Next: one\nNext: two\nNext: three` → `three` (parked: `Next: one`, `Next: two`)
- `- Next: a\n* Next: b\nNext: c` → `c` (parked: `Next: a`, `Next: b`)
- `Next: a\n~~~\nsome text\n~~~\nNext: b` → `b` (parked: `Next: a`)
- `~~~\nNext: fenced\n~~~\nNext: real` → `real`
- `Intro\n```\nNext: fenced\n~~~\nNext: real` → `real`
- `~~~\nNext: fenced\n```\nNext: real` → `real`
- `Next: run: the tests` → `run: the tests`
- `**Next: run the tests**` → `run the tests**`
- `Next: **run** the tests` → `run** the tests`
- `Next: run the tests?` → `run the tests?` (asks)
- `Next: run the tests\nOk?` → `run the tests` (asks)
- `- Next: run the tests` → `none`
- `next: run the tests` → `none`
- `Next : run the tests` → `none`
- `~~~\nNext: fenced\n~~~` → `none`

## Size cap

Cap: 3,500 characters. The unit is the JS string length (UTF-16 code units) of the trimmed body.

Two settings, both defaulting to 3,500:

- `prepare.max_torch_chars` (`max_torch_chars` in PREPARE_DEFAULTS): manual torches.
- chain `torch_max_chars`: chain generations. Configured null means uncapped.

A torch is also capped at 15 non-blank lines (`prepare.max_torch_lines` in PREPARE_DEFAULTS; chain `torch_max_lines`, null meaning uncapped); blank lines do not count.

Over either cap means recompress, never truncate. Not cap-checked: gen-0 chain seed torches (a provider-seeded torch is well past the cap) and chain stashes.

## Waiting torch

The torch parked to survive `/clear`, picked up by the next session started in the same terminal pane and the same project: the session's folder is the record's `cwd` or inside it, or the other way round. A session in another project leaves it parked.

- Folder: `<config>/engram-torch-pending/`, where `<config>` is `CLAUDE_CONFIG_DIR` or `~/.claude`.
- Pane key: the first of these environment variables that is set and non-empty, as `NAME=value`, tried in this order (innermost multiplexer first). None set means no pane key, and nothing is parked.
  1. `TMUX_PANE`
  2. `WAVETERM_BLOCKID`
  3. `TERM_SESSION_ID`
  4. `ITERM_SESSION_ID`
- File: `<first 16 hex of sha256(key)>.json`, one per pane. Claimed by rename, so only one session ever reads it. Expires after one hour.
- Record fields: `key` (pane id, e.g. `TMUX_PANE=%3`), `cwd` (canonical path), `ts` (ms epoch), `body` (the torch). Optional: `recap` and `auto: true`.
- Claim marks, next to the file: a claim renames `<file>` to `<file>.claim-<pid>-<8 hex>`, reads it, writes `<file>.claimed` holding the record's `ts` as decimal text, then deletes the claim file. A reader asking whether the torch with a given `ts` is still held counts all three: `<file>` carrying that `ts`, a `.claim-` file carrying it (mid-claim), or `<file>.claimed` holding it (claim finished).

## Saved torches

- Saved: `<config>/torch/saved/<project key>/<name>.md`.
- Settled chain-blocked torches: `<config>/torch/retired/<project key>/`.
- `<project key>` is `<project folder name>-<hash>`: the hash is the first 8 hex characters of the SHA-256 of the project root's real path (symlinks resolved, true case).
- A lookup never renames or moves a folder. Folders named by the bare project folder name predate the key; `chain migrate` moves their contents to keyed folders, and `chain migrate --from <old path>` adopts the items of a project that moved from `<old path>`, rewriting each adopted torch's `project:` line to the new root.
- When this project has no keyed saved folder, `stash ls` and `resume` look, read-only, for same-named leftovers and print one `note:` line per finding on stderr naming the `chain migrate` call that adopts them. They offer items whose old project root no longer exists and this project's unmigrated items, never a same-named project whose root still exists.
- No index file; listing scans the folder.
- Each file carries a `project: <absolute root>` line.
- `<config>` is `CLAUDE_CONFIG_DIR` or `~/.claude`.

A saved torch is `---`, frontmatter lines, `---`, then the body. Each frontmatter line is `key: value` on one line, unquoted. Written in this order:

- `title` (always): one line. The `--title` flag, else derived from the body: take the first non-empty line, strip leading `-`, `*`, `#`, `>` and whitespace, strip a leading `/goal ` (any case), strip one leading `Handoff` or `Done when` label (any case) with its `:`, `—`, `–` or `-` separator, collapse whitespace. A result over 56 characters is cut to its first 56 characters and then, if a space sits at index 34 or later in those 56, back to the last such space; trailing whitespace is dropped and `…` appended, so a cut title is at most 57 characters and a cut with no space past index 33 lands mid-word. `untitled` if the result is empty.
- `name` (always): the file name without `.md`. Lowercase letters and digits joined by `-`, at most 6 words, from the `--name` flag, else the title; `note` if empty. If a file of that name already belongs to a different project, `-<first 6 hex of sha1(project)>` is appended.
- `scope` (always): `project`.
- `last_verified` (always): `YYYY-MM-DD`, the day it was saved (UTC). Retitling keeps it when the file has one; a file without it gets the retitling day.
- `ttl` (always): `30d`. Written only; no reader parses it.
- `project` (always on a new save): absolute project root. Retitling a file that had none writes none.
- `run` (optional): the chain run key, written only when given.
- `kind` (optional): written only when given. `chain-done` marks a finished chain.

When a field is missing, readers use: `name` = file name, `title` = `name`, `scope` = `project`, `last_verified` = none, `project` = none.

## Config

Torch reads the `prepare` section of its config. `prepare.cut_threshold_tokens` is a token count, default 110000, the context size at which a chain generation is cut. Torch does not act on it; it is held here so `torch config prepare --json` returns it with the other `prepare` keys, and chain reads it from there. The value is not validated.

- Defaults, then the global file, then the project file, merged per key: a project key beats a global key, which beats the default.
- Global file: `<config>/torch/config.json`. Project file: `<project root>/.torch/config.json`.
- A layer with no `prepare` section in its torch file falls back to the `prepare` section of `<config>/engram/config.json` (global) or `<project root>/.engram/config.json` (project).

## Project root

`<project root>` is found from the working directory, walking up through its ancestors:

- First, the nearest directory that contains `.git` (a directory or a file).
- If no ancestor has `.git`, the nearest directory that contains `.engram` or `.torch`.
- If neither is found, the working directory itself.

A `.git` anywhere above beats a `.engram` or `.torch` closer to the working directory.

That directory is then mapped to the shared root, which is what `<project root>` means everywhere in this spec:

- If `ENGRAM_ROOT` is set and non-empty, its value (as an absolute path) is the project root, and the walk above is not used.
- Otherwise, if the directory found by the walk holds a `.git` file (a linked git worktree) whose `gitdir` has a `commondir` that resolves to a `.git` directory, the project root is the main checkout holding that `.git` directory.
- Otherwise, the directory found by the walk.

The project config file lives under this root, and `<project folder name>` is its base name.
