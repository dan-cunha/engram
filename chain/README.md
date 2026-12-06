# chain

A chain hands a long job to a series of fresh headless `claude -p` generations that each run to a torch and start the next, plus the in-pane hooks that keep a session going.

Chain registers the auto-torch hooks, and its `chain` command has the autotorch-state, autotorch-root and `config autofire` commands alongside the runner commands (`chain help` lists them all).

Chain depends on the `torch` plugin.

The `/chain:chain` skill starts a detached run from a Done-when condition.

## Next auto-fire

A Stop hook (`hooks/next-autofire.mjs`) reads the final message's `Next:` line. While the pane is armed, and the Next needs no input from the user, the hook blocks the stop so Claude runs it: inline for a plain `Next:`, or through `torch:torch` for a `Next 🔦 …:` / `Next (torch):` line. A plain `Next:` goes through `torch:torch` too once context reaches `autofire.pause_cut_tokens`; a transcript that cannot be read counts as past the cut. A torch Next, or an armed pane's plain Next at or past the cut, is held while background tasks run and fires when they finish; a plain Next past the cut only because the transcript is unreadable is not held, since the tasks cannot be read either. A torch needs a Wave pane with working `wsh sendinput`; without one, those Nexts are not run and the stop is allowed. Disarmed, the hook never blocks, unless `autofire.inline_requires_arm` or `autofire.torch_requires_arm` is `false` for that kind of verdict. The armed stretch ends, and the pane disarms with one desktop notice ("auto-torch off after N generation(s): <reason>"), when a stop is let through with no Next (unless the message closes with a `⏳ Queued:` line while background tasks are open or unreadable, which keeps the arm and the chain count), with a parked Next, at `max_chain`, or after a dashboard Stop, whether or not a run dir was opened; holding a Next for open background tasks is not an end. `autofire.max_chain` caps the chain; `ENGRAM_AUTOFIRE=0` or `autofire.enabled: false` turns it off.

- **Auto-fire is off by default and armed by a prompt phrase.** A pane, or a session with no pane id, starts unarmed. A prompt containing "auto torch", "auto-torch", "autotorch", "auto next", "auto-next" or "autonext" arms it and prints "auto-torch armed" via the UserPromptSubmit hook (`hooks/auto-torch-arm.mjs`). The arm lasts until a prompt says "auto torch off" (or "turn off auto-torch", "disable auto next"), the dashboard Stop, or the end of the armed stretch (see below). A pane state file written before state version 2 reads as unarmed. Outward acts still park. `autofire.inline_requires_arm: false` restores inline and park verdicts while disarmed; `autofire.torch_requires_arm: false` does the same for torch verdicts.
- **The arm carries only across its own handoffs.** When an armed pane runs `engram torch --pend --auto`, the PostToolUse hook `hooks/autotorch-pend.mjs` records the generation in the pane state (`pended`) right then; the SessionStart hook `hooks/autotorch-session.mjs` re-arms the pane from that mark when `/clear` follows, but only while that same waiting torch is still parked or was just claimed (a newer plain pend replacing it arms nothing), and the `go` that torch's `torch-autoclear` types does not disarm. It never reads the waiting torch, which the torch plugin's `hooks/session-handoff.mjs` claims, so the two hooks run in either order. Every other new session disarms the pane and closes any open run silently, even when `CLAUDE_ENV_FILE` is missing: `startup`, `/clear` with no auto torch pended, and `resume` unless the resumed session is the one the pane was armed in. `compact` changes nothing. Nested `claude -p` sessions, chain runs and `ENGRAM_AUTOFIRE=0` are left alone. The chain count carries across handoffs, so `max_chain` caps the whole armed run.
- **Steps that need the user are parked.** While armed, a `Next:` that matches push, merge, PR/MR, deploy, release, publish, send/post externally, delete, drop, `rm -rf`, or `reset --hard` is never run or torched: the hook tells Claude to finish every other unblocked step, then close with the parked step as `Next:`. The same parked `Next:` coming back lets the stop through. A Next the model judges to need the user is told the same thing; when the model closes with that same Next again, the hook records it as parked and the run ends as parked. The same-Next match ignores the `🔦` label, `**` markup, case, extra spaces and a trailing period.
- **Armed runs show on the dashboard.** The first armed handoff opens a run under the chain root (`run.json` with `kind: "autotorch"`), with each generation's `gen-N.torch.md` and `gen-N.session.json`, and `parked.jsonl` for parked steps. The Work tab lists it, shows parked steps as "Waiting on you", and its Stop writes `STOP`, which the hook sees at the next stop. When the run ends (cap, STOP, parked steps only, or no further `Next:` and no closing `⏳ Queued:` line over open tasks) one desktop notice says auto-torch is off and the pane disarms: after the user answers a parked step, auto-fire stays off until a prompt arms it again, and the next armed handoff opens a fresh run.

### Auto-fire policy keys

These keys sit under `autofire` in the global store's `config.json` (`~/.claude/engram/config.json`); the project store's `config.json` overrides them key by key. A list replaces its default whole, except `arm_phrases`, which extends it. Defaults are in `lib/autotorch.mjs`, `lib/autofire-vocabulary.mjs` and, for the `park_*` lists, `lib/wait-list.mjs`. Every configured word, phrase and name is matched literally.

| Key | Default | Used for |
|---|---|---|
| `user_name` | `"the user"` | the name in the hook's block reasons, in the verify-first check (`<name>, check ...`), and in the dashboard sender's earlier name (`<name> (engram dashboard)`) |
| `user_subject_pronoun` | `"they"` | "only `<they>` can do" in the park instruction |
| `user_possessive_pronoun` | `"their"` | "a choice in `<their>` domain" in the park instruction |
| `arm_phrases` | `["auto torch", "auto-torch", "autotorch", "auto next", "auto-next", "autonext"]` | the phrase that arms auto-fire; "turn off", "disable", "stop" and "off" around it disarm. A configured list adds to the built-in phrases, which keep working, including "auto torch off" |
| `park_verbs` | push, deploy, redeploy, publish, ship, each with its `-s`, `-ed`, `-ing` forms | a `Next:` containing one of these words parks |
| `park_release_verbs` | release, releases, released, releasing | parks unless followed by builds, notes, candidates and the like |
| `park_send_verbs` | post, send, publish, upload, submit, share, announce, notify, email, e-mail, message, dm, ping, forward, reply, replies, respond, comment | stems; park when aimed at a target in `park_external_targets` |
| `park_send_objects` | email, message, comment, dm, notification, invite (and plurals), slack, reply, replies | parks after "send" |
| `park_post_objects` | comment, message (and plurals), reply, replies | parks after "post" |
| `park_external_targets` | github, gitlab, bitbucket, jira, linear, confluence, notion, wiki, slack, discord, teams, twitter, reddit, email, e-mail (and plurals) | targets of a send verb |
| `park_external_target_nouns` | channel, ticket, issue, thread, customer, client, team | targets of a send verb when written "the `<noun>`" |
| `park_change_requests` | PR, MR, pull request, merge request (and plurals) | a Next that acts on one parks; also a send-verb target |
| `park_remote_nouns` | s3, gcs, ec2, prod, production, staging, remote, cloud, bucket, database, secret, account, ... (see `lib/wait-list.mjs`) | parks when a delete verb reaches one |
| `park_destroy_verbs` | delet, drop, remov, destroy, purg, wip, eras, nuk, truncat, trash | word stems; a delete verb aimed at a remote noun or a path outside the repo parks |

With the built-in name, the block reasons read "needs the user" and "does not need the user"; to use a personal name, set `{"autofire": {"user_name": "Sam", "user_subject_pronoun": "she", "user_possessive_pronoun": "her"}}` (any pronoun pair works, for example `"they"`/`"their"` or `"he"`/`"his"`).
