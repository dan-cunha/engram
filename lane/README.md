# lane

One readable point per turn, in the same shape every time, honest about what didn't happen.

## What is built

`rules/`, `lane build`, and the generated output style.

```
lane build [--check] [--reader <name>]   compile rules/ → output-styles/lane.md; --reader fills {{reader}} (default "the user")
lane rules                               list rules + the absolute path to edit
lane status                              is the style built, in sync, and registered
```

The clarity plugin was absorbed here on 2026-08-11 — its nine contract rules are
now files under `rules/` tagged `source: clarity`. The `clarity/` directory was
dropped 2026-09-17; the clarity contract's original wording is in this
repository's git history from before that.

Not built yet: the proceed-token and AskUserQuestion hooks, `lane friction` and the statusline badge.

## Skills

`/lane:try-again [quoted line or term]` — manual-only: re-explain the last reply when it did not land.

## Rules are files; the style is a build artifact

One file per rule under `rules/`. `lane build` concatenates the `status: active`
ones into `output-styles/lane.md`, so **only active rules cost standing tokens**.
`lane build --check` fails on drift, and also fails on any unexpected file in
`output-styles/` — that directory is a second channel into the system prompt, and
a stray file there loads as a user output style invisible to a `lane.md` diff.

```
---
id: answer-first
status: active          # active | pending | retired
section: shape          # shape | behavior
order: 20               # unique within a section; makes the build deterministic
added: 2026-07-30
author: human           # every rule is human-authored; there is no other value
evidence: why this rule exists
enforced_by: …          # optional: the hook or command that backs it
signal: …               # optional: the friction signal that catches it
---
**Line 1 is the answer.** …
```

`status: pending` means the rule is authored but its enforcer isn't built yet, so
it carries no standing text. A rule with neither a hook nor an easier correct path
gets no standing text at all — it is caught as friction instead.

## lane never writes a rule

There is no `lane rules retire`, no `revive`, no candidate file, no inbox, no
findings log. `lane rules` prints each rule's absolute path; editing that file is
how a rule is added, reworded, or retired. Authorship is human, in a reviewable
diff, always.

This is structural, not a promise: the only write call site in the plugin is
`writeStyle()` in `lib/rules.mjs`, and `tests/nowrite.test.mjs` asserts that by
grep over source plus a before/after hash of `rules/`. `LANE_RULES_DIR` is a
**read-only** override — no write path consults it, so a relocated rules dir
cannot be used to build a shadow rule set.

Note that `chmod -w rules/` is *not* a usable control and is deliberately not
used in the tests: on macOS it permits writes to files that already exist and
blocks only create/unlink/rename, and a process can chmod its own restraint away.

## How a rule gets added

Friction happens → `/fork` the session → write the rule file in the fork, with the
instance still in context → commit the diff. No capture ritual, no new habit.

## Install

Install the plugin as described in the repository root README (`/plugin install lane@engram`), then set `"outputStyle": "Lane"` in `~/.claude/settings.json`. The plugin ships the style natively, so do **not** also symlink `output-styles/` into `~/.claude`, which creates a duplicate load path the CLI warns about.

Put `bin/lane` on your PATH by symlinking `<plugin dir>/bin/lane` into a directory on it, for example `~/.local/bin/lane`.

## Environment

| Var | Default | Effect |
|---|---|---|
| `LANE_RULES_DIR` | `<plugin>/rules` | Read rules from elsewhere. Reads only. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Where `lane status` looks for `settings.json`. |

Node 18+, no dependencies, `node:` builtins only. `npm test` → `node --test tests/*.test.mjs`.

Eval cases that use fixtures must be run with `claude plugin eval <lane dir> --scaffold`.
