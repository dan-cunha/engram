# engram

A Claude Code plugin marketplace with seven plugins.

- **engram**: Memory, learning, and handoffs on native Claude Code primitives. Plain record files with one index per store, printed whole at session start; saved only through the capture skill after the user's yes.
- **torch**: Handoff notes (torches) between Claude Code sessions.
- **chain**: Headless chain runner and in-pane keep-going hooks for Claude Code.
- **dashboard**: The one screen for work items, live Claude Code sessions and permission prompts, reading Herd's `monitor-dump`.
- **lane**: Response contract: one readable point per turn, in the same shape every time, honest about what did not happen, as a generated output style.
- **recall**: Find, summarize, and resume past Claude Code conversations by keyword, time, files touched, or tools used.
- **decision-review**: Decision decks: a fixed page that asks the user for answers card by card, with a validator, quick approvals and synced answers.

## Install

```
/plugin marketplace add dan-cunha/engram
/plugin install engram@engram
/plugin install torch@engram
/plugin install chain@engram
/plugin install dashboard@engram
/plugin install lane@engram
/plugin install recall@engram
/plugin install decision-review@engram
```

Install torch with engram, and torch and chain with dashboard: engram needs torch, dashboard needs torch and chain, and chain needs torch. The other plugins are optional. See [engram/INSTALL.md](engram/INSTALL.md) and [dashboard/INSTALL.md](dashboard/INSTALL.md) for the full walkthroughs and troubleshooting.

## Requirements

- All plugins: macOS or Linux (POSIX shell; on Windows, use WSL), git, and a `claude` CLI (Claude Code) you are logged into.
- engram, dashboard, torch, chain: Node 22 or newer.
- lane: Node 18 or newer, only to regenerate its output style with `lane build`; the installed style needs no Node.
- decision-review: Node (its scripts are `.mjs`); no minimum version is declared.
- recall: Python 3.9 or newer (standard library only).
- dashboard: the always-on dashboard (LaunchAgent) is macOS only.
- chain: a plain `Next:` auto-fires inline from the Stop hook in any terminal; torch handoffs (`Next 🔦`, or a Next past the context cut) need a Wave terminal pane with `wsh`. Chain generations run with `--permission-mode bypassPermissions`.
- torch: auto-clear works only in the Wave terminal (`wsh`).
- decision-review: decks run in the claude.ai artifact runtime.

## License

MIT. See [LICENSE](LICENSE).
