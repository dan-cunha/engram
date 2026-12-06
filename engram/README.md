# engram

Memory, learning, handoffs, and file context that survive `/clear` across sessions — on native Claude Code primitives, with none of OpenWolf's bloat. Memory is plain record files with one index per store, printed whole at session start; the only write path is the `engram:capture` skill, after the user's yes.

## Principles (anti-bloat)

1. **Say it once.** One record per fact, one index line per record, one write path.
2. **Keep the index short.** Session start prints both indexes whole, and Claude Code cuts session-start text at 10,000 characters. That is the real ceiling.
3. **No cron; always-on only as the one screen.** `engram dashboard` is the one process engram runs that holds a port. Launched by hand it exits when its browser tab stops heartbeating. Started with `--always-on` (for example from a LaunchAgent) it stays up as the one screen for work items, live Claude Code sessions and permission prompts, reading Herd's `monitor-dump`; Herd stays the watcher and the only notifier.
4. **Capture by exception, not mandate.** A memory is proposed at a real landmine, saved only after the user's yes — never auto-logged on every edit.
5. **Plain files you can read and delete.** Records are markdown; `prune.md` (read only when the user asks to prune) walks the removal.
6. **Never cache derived status.** State is computed from source-of-truth at read; no status flag is written and later trusted.

## Architecture

Files + Claude Code hooks + a `engram` CLI. Two **local-only (gitignored)** memory stores, each holding plain record files `<slug>.md` and one `INDEX.md`:

- **Global** `~/.claude/engram/` — records that apply everywhere.
- **Project** `<repo>/.engram/` — records for this repo (a linked worktree uses its main checkout's store), `config.json`, and `stash/` (dormant torches — not records). `save.mjs` adds `.engram/` to the repo's `.gitignore` when it creates the directory.

One **SessionStart** hook, `loader/loader.mjs`, is the memory loader: it prints `# engram`, then the global index under `## global` and the project index under `## project`: each section is that index's `- [name] summary` lines, whole, with no token budget and no expiry. Other text in `INDEX.md` is not printed, and `save.mjs` rewrites `INDEX.md` to those lines only. A missing `INDEX.md` is generated from the records. A store with no records gets no section, and when both are empty there is no `# engram` block. Claude Code cuts session-start text at 10,000 characters, which is the real ceiling. The torch plugin owns the non-memory SessionStart part: its `hooks/session-handoff.mjs` carries the open-threads count line, the pending torch on `clear`, and auto-torch arming, and its `hooks/torch-autoclear.mjs` types `/clear` for auto-/clear. The torch and chain plugins install with engram, so torch pickup on `/clear` and auto-/clear come with it. The loader and torch's handoff hook run in parallel, so their output arrives as separate context blocks in no fixed order.

One **write path**: the `engram:capture` skill. It checks the indexes for a duplicate, proposes a new record or a replacement once, waits for the user's yes, then runs `skills/capture/save.mjs`. `hooks/guard.mjs` is a Claude Code `PreToolUse` hook that asks before any other write to a store (Write, Edit, `apply_patch`, Bash and exec alike) and lets the plain `save.mjs` invocation through. It cannot see HTTP writes, so the browser gets its own gate: every `/api/*` route, writes and `/api/herd/*` included, requires the session token (minted at boot, carried in the URL fragment, remembered in the browser's localStorage) after a host and origin check.

See `references/record-model.md` for the record and index format and the write protocol.

To install engram, see [INSTALL.md](INSTALL.md).

## CLI

```
engram dashboard                the store in the browser: Work (items, chains, handoffs), Sessions (live sessions, permission prompts), Findings (when `dashboard.findings` is set)
engram state --json             the state the dashboard reads, as JSON; `store` is the absolute project store and `globalStore` the absolute global store, which the app reads for its own files
engram config <prepare|autofire> --json   that config section merged, as JSON; engram autotorch-state --json <pane-key>...   auto-torch pane state as JSON; engram autotorch-root --json   {root} of the auto-torch run root; engram fit --json   {ok, n, cap, over}
engram fit [--max n] <body>     measure a torch against prepare.max_torch_chars (3500); exit 1 = over
engram torch --draft [--session <id>]   the deterministic half of a torch: git Where + verbatim plan steps
engram stash [flags] <body>     stash a torch to disk; title auto-derived (--title override, --name slug)
engram stash ls [--all]         list stashed torches (this repo, or --all across repos)
engram stash rename <slug> <title>   retitle a stashed torch
engram resume [slug]            list stashed torches, or inject + atomically pop <slug>
engram stash ls --json [--all] [--stash-dir <path>]   the stashes (with bodies) or, with --all, the index rows, as JSON; engram stash rename <slug> --json --title <text> [--stash-dir <path>]; engram resume <slug> --json [--stash-dir <path>] pops without injecting and prints {ok, name, title, body}; engram stash --json --yes [--run <key>] [--kind <kind>] prints {ok, path, name, title}
```

## Skills

| Skill | Invocation | Does |
|---|---|---|
| `capture` | model, or `/engram:capture` | propose a record at a real landmine, check the indexes for a duplicate first, and save it with `skills/capture/save.mjs` after the user's yes (`--remove` deletes one) |
| `dashboard` | model on request, or `/engram:dashboard` | runs `engram dashboard` in the background and replies with its URL; the CLI opens the browser |

## Next auto-fire

The Next auto-fire hooks, arm phrase and policy keys are chain's; see `chain/README.md`.

## Work tab

**New chain** at the top of the queue starts a chain run in the dashboard's project from a Done-when condition and a first Next step. **Start chain** on a handoff starts one in the handoff's project, with the handoff as the first torch; the handoff stays in the stash. Both run the same pre-flight as `engram chain start --detach` and refuse with its reason.

Starters under `dashboard.starters` (same project-then-global lookup as `dashboard.work`) add a kind picker to **New chain**: pick one, paste one input, and the chain starts. The first capture group of `match` (or the whole match) replaces `{{input}}` in `goal`, `torch` (string or array of lines), `check` (a shell command, exit 0 when done), and `title`; `cwd` sets the run's directory. Only the matched text reaches the check, so `match` must not admit shell metacharacters. A starter with `command` (an argv array, `{{input}}` filled per argument, run without a shell) runs that command instead of starting a chain itself — for a tool that launches its own chains — and shows its last output lines.

```json
{ "dashboard": { "starters": [{ "name": "Start Work Thread", "input": "Jira link", "match": "\\b([A-Z][A-Z0-9]+-\\d+)\\b",
  "title": "work {{input}}", "goal": "card {{input}} is in Ready For Code Review", "check": "my-check {{input}}",
  "torch": ["# Work {{input}}", "", "## Next   /work {{input}}"] }] } }
```

The Work tab lists work items reported by provider commands named under `dashboard.work` in the project store's `config.json`, or the global store's (`~/.claude/engram/config.json`) when the project sets none:

```json
{ "dashboard": { "work": [{ "name": "Reviews", "command": ["my-watcher", "dashboard"] }] } }
```

Each command runs when the tab opens, every 60 seconds while it stays open, and on Refresh. It prints one JSON object:

```json
{ "title": "Code reviews", "note": "paused", "items": [
  { "key": "PROJ-1", "title": "…", "url": "…", "status": "In Review", "tone": "plain", "error": null,
    "people": [{ "role": "Assignee", "name": "…" }, { "role": "Reporter", "name": "…" }],
    "runs": [], "children": [
      { "key": "app!12", "title": "…", "url": "…", "status": "opened", "tone": "live",
        "runs": [{ "label": "0a1b2c3d", "status": "running", "tone": "live", "detail": null, "updated": "<ISO time>", "from": null, "run_dir": "<chain run dir>" }] } ] } ] }
```

`people` is optional; the sidebar lists each role and name under the card. `tone` is one of `good`, `warn`, `bad`, `plain`, `live`; an item with a `warn` or `bad` run moves to Needs you and counts in the topbar's needs-you total. A `run_dir` inside `~/.claude/chain/` gains the chain run's state and generation, and an Open run button that opens it on the Work tab.

The Live sessions panel lists Herd's Claude Code sessions and pending permission prompts, read from `monitor-dump` through `GET /api/herd/sessions` and `/api/herd/pending`. A prompt can be approved, denied or answered (`AskUserQuestion` takes answers), a session can be sent a reply, **Jump** focuses its terminal, and **Peek** shows a session's last 6 transcript messages, through `POST /api/herd/answer`, `/send` and `/jump` and `GET /api/herd/peek/:sessionId`. Herd's watcher, permission bridge and menu-bar widget stay the backend and the only notifier; the panel shows an error when `monitor-dump` is missing.

The Findings tab appears when commands are named under `dashboard.findings` (same lookup). Each runs when the dashboard starts, every 13.5 minutes after, and on Refresh; the result is kept for 15 minutes. It prints one JSON object with `total` and `weeks` (rows of the same shape), and optionally `days`, which the tab shows instead of weeks, each with `cards` to drill into:

```json
{ "total": { "reviewed": 4, "reviews": 6, "meanRounds": 1.5, "findings": 3, "perMr": 0.8,
    "severity": { "❌": 1, "⚠️": 1, "💡": 1 },
    "outcome": { "fixed-verified": 1, "tracked": 0, "declined": 0, "withdrawn": 0, "downgraded": 0, "rejected": 0, "reason needed": 0, "resolved-no-disposition": 0, "open": 2 },
    "humanReplies": 1, "slashCommands": 0, "rounds": { "1": 3, "2": 1 }, "preExisting": 0 },
  "weeks": [{ "week": "2026-11-16", "reviewed": 4, "…": "same fields as total, without rounds and preExisting" }],
  "days": [{ "day": "2026-11-20", "…": "same fields", "cards": [{ "card": "PROJ-1", "cardUrl": "…", "…": "same fields",
      "mrs": [{ "mr": "group/app!12", "url": "…" }],
      "threads": [{ "severity": "❌", "title": "…", "url": "…", "mr": "group/app!12", "mrUrl": "…", "at": "2026-11-20", "outcome": "open" }] }] }] }
```

A findings command may also add an optional top-level `vocabulary` object beside `total` and `weeks`: the words and column set of the Findings tab (keys in the table under [Provider vocabulary](#provider-vocabulary)). engram passes `vocabulary` through only when it is an object. The tab resolves one vocabulary: the defaults, overlaid by the work providers' declarations, then by each findings provider's, in provider order. It reuses the Work words `issueNoun` (the card link) and `reviewNoun` (the review column, labels and progress text), so those are declared once. Plurals of the review noun are the noun plus `s` (`MR` reads `MRs`, `Patch` reads `Patchs`); there is no key for an irregular plural. A findings provider's declaration applies from its first result: until then, the loading text uses the Work overlay and the defaults. A provider whose refresh fails keeps its last declared vocabulary, as a work provider does; one that answers without a `vocabulary` loses it.

The header's Host button adds checks from commands named under `dashboard.health` (same lookup). Each runs on every health check, at most every 10 seconds, and prints `{ "checks": [{ "key": "pause", "label": "Poller", "value": "paused", "level": "warn", "detail": "…", "tag": "Poller paused" }] }`; `level` is one of `ok`, `warn`, `bad`, `unknown`, and `tag` is the header text when that check is the worst. A command that fails or prints no `checks` array shows as one `unknown` check.

### Provider vocabulary

A work provider may add an optional top-level `vocabulary` object beside `items`, `board` and `vulns`: the words its statuses, run kinds and links use. The page and the shared board logic read these words from it; a key a provider leaves out keeps the built-in default, and the defaults are the words the Work tab always used, so a provider that declares nothing renders as before. engram passes `vocabulary` through only when it is an object.

The Work tab uses one vocabulary: the defaults, overlaid key by key by each provider's declaration in provider order (a later provider wins a key both declare). It is not scoped per provider. A key of the wrong shape is ignored and keeps its default; unknown keys are ignored.

```json
{ "vocabulary": { "settledStatuses": ["Shipped", "Dropped"], "issueNoun": "Issue", "reviewNoun": "PR", "reviewsHeading": "Pull requests" }, "items": [] }
```

| Key | Type | Default | Matched |
|---|---|---|---|
| `settledStatuses` | strings | `ready for release`, `released`, `done`, `closed`, `resolved`, `vulnerability resolved`, `won't do`, `won't fix`, `wont do`, `wont fix`, `cancelled`, `canceled`, `abandoned` | a card's `status`, whole string, any case. Settled cards read as done or earlier and no longer need you. |
| `verdictCardWords` | strings | `qa` | a card's `status` contains one as a whole word, any case. A run whose status is `verdictRunStatus` then leaves the card needing a human verdict. |
| `verdictRunStatus`, `queuedRunStatus`, `noReviewRunStatus` | string | `qa-review`, `queued`, `no-mr` | a run's `status`, exactly. A `queuedRunStatus` run files its card under Queued; a `noReviewRunStatus` run adds "· no `reviewNoun`" to a waiting card. |
| `stoppedRunStatuses` | strings | `blocked`, `dead`, `failed`, `stopped` | a run row's `status`, exactly: it stopped without finishing, so dragging its card to the first column requeues it. |
| `finishedRunStatuses` | strings | `done`, `pass`, `fail`, `qa-review`, `superseded`, `merged` | a run row's `status`, exactly: it finished, so it is not requeued by its chain's state. |
| `failedGenerationStates` | strings | `check-failed`, `timed-out`, `gave-up`, `launch-error` | a generation's state, exactly; its pip shows failed. |
| `runKinds` | object, word to label | `review`, `re-review`, `rereview` to `Review`; `qa`, `qa-chain` to `QA`; `rework` to `Rework`; `respond` to `Respond`; `work` to `Work` | the first word of a run's name, any case; the label tags the card. |
| `reviewRunWords` | strings | `review`, `re-review`, `rereview` | the start of a run's name, followed by a word boundary, any case: a review run. |
| `queuedKinds`, `queuedKindFallback` | object, string | `qa` to `QA`, `rework` to `Rework`, `respond` to `Respond`; fallback `Review` | a queued run's `label`, exactly; the fallback names any other label. |
| `issueNoun`, `reviewNoun`, `reviewsHeading`, `cardHeading`, `searchPlaceholder` | string | `Tracker`, `MR`, `Merge requests`, `Card`, `Find cards, MRs, runs` | the words on the copy buttons (including the team run header's), the "MR ↗" and "Tracker ↗" buttons, the card and review-list headings, and the topbar search box. |
| `reviewClosedWords` | strings | `merged`, `closed` | a review child's `status` contains one, any case: it is closed, so the card's first open review is preferred. |
| `reviewKeySeparator` | string | `!` | a review child's key is `<repo path><separator><number>`; the repo name and the number on a card face come from it. |
| `reviewStage` | string | `review` | the board stage key whose cards show the review number. |
| `reviewAgentName` | string | `Reviewer` | The name of the automated review and QA agent: the heading and timeline label of its section on a card, "From `reviewAgentName`" on the handoff marker, and the vulnerability onboarding lines. |
| `reviewAgentOwner` | string | `reviewer` | A card place's `owner` that marks the review agent as holding the card's current step, so the card shows the agent's phase chip; its owner lane keeps the accent color. Like every key, it applies to every provider's cards. |
| `reviewAgentPhases` | object, phase key to row label (not empty, no integer-like keys) | `review` to `Review`; `qa` to `QA` | The phases of a card's `reviewAgent` object, in row order, and their labels in its drawer; also the kinds a place's `reviewAgent` list keeps. A timeline step's `track` outside the keys falls to the first key. It applies to every provider's cards: a provider whose cards use other phase keys loses those rows. |
| `handoffOwner`, `handoffStage` | string | `local`, `qa` | A card place with this `owner` and `stage` and a `handoff` shows the Local row's "From `reviewAgentName`" marker. |
| `handoffTitle` | string | `<reviewAgentName> deferred QA to a local run` | The tooltip text of that handoff marker. |
| `vulnNoun`, `dueLabel` | string | `Vuln`, `due` | The tag on a vulnerability card (`vulnNoun`), and the word before a due date (`dueLabel`) on a vulnerability card, group and tooltip. Both follow the vocabulary overlay: a later declaring provider wins. The lane heading and the kind filter's label are not vocabulary: they are the `vulns.title` of the first provider that returns `vulns`, even when its groups list is empty. |
| `pollerName`, `pollerWords`, `heldBy` | string; object of strings; string | `Poller`; `slots` `Slots`, `live` `live`, `paused` `paused`, `resumed` `resumed`, `pause` `Pause`, `resume` `Resume`, `polled` `polled`, `next` `next`; `held by` | The poller's name (strip, menu heading, banner, toasts), its words (the slots label, the live and paused states, the pause and resume buttons, "polled" and "next" before the poll times, and `resumed` in the banner and toast), and the word in a held-resource tooltip ("`resource` held by `card`"). The phrases around these words ("— no new runs start until …", "No capacity information from this provider") stay engram's own English. Declare only the `pollerWords` entries you change: an entry that is not a non-empty string ignores the whole object, and an unknown entry is ignored. A later declaring provider's `pollerWords` replaces an earlier one's whole, like every other key of the overlay (no merge per entry). |
| `resourceWaitPattern` | regex source with two capture groups (resource, holder), compiled with no flags (case-sensitive); a match with an empty or missing group is not a wait | `^waits for (.+) \(held by (.+)\)$` | A queued card's wait detail that the page shows as "queued, waiting on `resource` — in use by `holder`"; those surrounding words stay engram's own English. |
| `teamTitle` | string | `Team` | The title in the team page's browser tab ("engram · `teamTitle`"). The server renders the page with the default; the page sets the title from the vocabulary once the team work data arrives, so a declaration shows after the first load. The admin page title (the machine name) is not vocabulary. |
| `teamRunKinds` | object, card run label to board stage key (not empty) | `qa` to `qa` | The team page's card-level runs: a card's run reaches the team page only when its `label` is a key here (an exact, case-sensitive match), and its `kind` is the stage key it maps to (the page matches a run to a board stage by that key, so requeueing a stage looks for its runs); runs with any other label are not shown. A declaration replaces the whole map. The runs of a review child (merge request) take their `kind` from `reviewStage`. |
| `findingsHeading`, `reviewHost` | string | `Review findings`, `the review host` | The Findings tab's heading (`findingsHeading`), and the review host named in "Checking `reviewHost`", the thread links' tooltip and the loading text (`reviewHost`). |
| `findingsExplainer` | string | the sentence under the Findings heading, built from `reviewNoun` and `issueNoun` ("Findings and outcomes count by the day the finding was posted; MRs and reviews by the day of each review run. Open a day to see its Tracker cards, …") | The whole sentence under the heading. A declared string replaces it as written, so the nouns are not substituted into it. |
| `findingsColumns` | non-empty array of `{ label, tip, group, from, keys }`; every entry needs a non-empty `label`, `tip` and `group`, `from` one of `row`, `severity`, `outcome`, and `keys` a non-empty array of non-empty strings; one bad entry ignores the whole array | the 18 built-in columns in the groups `Volume` (`reviewed`, `reviews`, `meanRounds`, `findings`, `perMr`), `Severity` (`❌`, `⚠️`, `💡`) and `Outcome` (`fixed-verified`, `tracked`, `declined`, `withdrawn`, `downgraded`, `rejected` + `reason needed`, `resolved-no-disposition`, `open` from `outcome`; `humanReplies`, `slashCommands` from `row`), their labels and tooltips naming `reviewNoun` | The Findings table's columns, replaced as a whole and shown in the order given. A column's value is read from each row's `from` (`row` is the row itself; `severity` and `outcome` are its objects of the same names) at each of `keys`, summed when there are several; `label` is the header, `tip` its tooltip, and consecutive columns with the same `group` sit under one group header. A column that is zero in every row is hidden, as before. |
| `reviewUrlPattern` | regex source with two capture groups (repo, number), flag `g` | `https?:\/\/\S+?\/([^\/\s]+)\/-\/merge_requests\/(\d+)\S*` | review URLs in run and handoff titles, shortened to `repo<separator>number`. |
| `issueKeyPattern` | regex source | `^[A-Z][A-Z0-9]*-\d+$` | a card key that joins chain runs to the card when a run's name mentions it. |
| `handoffReviewPattern` | regex source, flag `i` | `^chain [\w-]+: MR !\d+ in \|\breview\b` | a handoff title that marks the handoff as a review. |

Word lists are arrays of plain strings, and a list with a non-string or empty entry is ignored as a whole; `[]` matches nothing. A pattern that is not a valid regex, or has too few capture groups, is ignored and keeps its default. The team page gets the declared overlay in the `vocabulary` field of its `GET /api/work` response (present only when a provider declares one) and reads it the same way.

The concierge's system prompt is templated from the global or project `dashboard.team.ask` block, beside `enabled`, `max_turns`, `max_concurrent` and `turn_timeout_ms`: `team_name` (string; the prompt opens "for the `team_name` team", and "for your team" when unset) and `vocabulary` (array of strings; each becomes a bullet at the top of the prompt's Vocabulary section, none by default). These are not part of the provider vocabulary above: the concierge reads only this block.

Limits:

- `runKinds` labels are also used, lowercased, as the stage hint for placing a blocked run on the board and for the kind filter, so a label should lowercase to a stage key.
- Words in `verdictCardWords` and `reviewRunWords` are matched on word boundaries; an entry that starts or ends with a non-word character (`QA!`, `(blocked)`, `C++`) must not touch a word character there instead. Strings are not trimmed.
- Declared patterns run in every viewer's page: a pattern over 200 characters is ignored, and text over 2000 characters is not tested against `issueKeyPattern`, `handoffReviewPattern` or `reviewUrlPattern`.

**Upgrading.** These defaults are now neutral and changed: `issueNoun` (`Tracker`), `reviewAgentName` (`Reviewer`), `reviewAgentOwner` (`reviewer`), `handoffTitle` (`Reviewer deferred QA to a local run`), `teamTitle` (`Team`) and `reviewHost` (`the review host`), plus the concierge's `team_name` (none; the prompt says "your team") and `vocabulary` (none beyond the built-in lines). A setup that relied on the old values must now declare them: the vocabulary keys in the work provider's top-level `vocabulary` object, and the concierge's under `dashboard.team.ask` in `config.json`.

### Tracker adapter

engram asks one external command about the issue tracker and code-review host, the way `dashboard.work` asks its providers. `tracker.command` in the global `config.json` is an argv array; engram runs it with a verb appended and reads one JSON object from stdout. There is no default: with no `tracker.command`, engram runs no tracker. To use the GitLab and Jira adapter (needs `glab` and `jira-api` on PATH), set `tracker.command` in the global config to `[node, <path>/adapters/gitlab-jira/tracker.mjs, ...flags]`. `null` or `[]` also means no tracker: `engram stash prune --blocked` says so and retires nothing, and `engram torch --draft` has no issue or review line. A project config can switch the tracker off for that project with `null` or `[]`; any other project `tracker.command` is ignored, and engram warns on stderr once per project config file and value, per process, naming the project config file and the global one where the setting belongs.

```json
{ "tracker": { "command": ["node", "/path/to/adapter.mjs", "--flag", "value"] } }
```

- `settled` — the `## Where` text of a chain-blocked stash arrives on stdin. Answers whether every issue and review it names is settled. Prints `{ "missing": ["names no card"], "refs": [{ "label": "MR grp/app!12", "state": "merged", "settled": true }, { "label": "card PROJ-1", "error": "…" }], "reasons": { "live": "…", "settled": "…" } }`. engram retires the stash only when `missing` is empty, no ref has an `error`, and every ref is `settled`; otherwise it keeps it, with `missing` joined by `; `, "a live query failed; unknown never retires", or `reasons.live`. Evidence lines are `<label>: <state>` or `<label>: unknown (<error>)`.
- `issue <name>` — runs in the repo root. Answers which issue the branch names, from the branch name alone: no network, so it cannot fail on a lookup. Prints `{ "issue": "PROJ-1" | null }`. engram asks it in its own call, before `branch`, so the draft's Where keeps the issue when the review lookup fails. An adapter that does not implement `issue` (an exit, a non-JSON reply or no `issue` text) is not an error: engram takes the issue from `branch`'s reply instead, so an adapter that speaks only `settled` and `branch` keeps working. An adapter must reject a verb it does not implement (exit non-zero): engram sends `issue` to every configured adapter, and one that treats every verb other than `settled` as `branch` would run its review lookup twice per draft.
- `branch <name>` — runs in the repo root. Answers which issue and review belong to the branch. Prints `{ "issue": "PROJ-1" | null, "review": { "line": "MR !12 opened https://…" } | null, "review_unknown": "<note>" }`. The `line` goes into the draft's Where; `review_unknown` (omit it otherwise) is a note printed on stderr when the lookup failed.

A missing command, non-zero exit, non-JSON output or timeout never retires a stash and drops the review from the draft, with a note saying why. The issue is dropped too only when `issue` and `branch` both fail to give it.

The gitlab-jira adapter takes two flags before the verb, with these defaults: `--settled-review-states merged,closed` and `--settled-issue-statuses "Ready For Release,Released,Done,Won't Do"`; set them as extra elements of `tracker.command` in the global config. They replace the old `stash.blocked_retire_mr_states` and `stash.blocked_retire_card_statuses` keys; `engram stash prune --blocked` refuses to run while either key is present.

Each flag takes a comma list and can be repeated; every occurrence is split on commas and the values accumulate, and `\,` is a literal comma inside a value (`--settled-issue-statuses "Done,Released" --settled-issue-statuses "Won't Do\, Later"` gives three statuses).

## Chain config

Keys under `chain` in the global store's `config.json` (`~/.claude/engram/config.json`) apply to every project; the project store's `config.json` overrides them key by key. Defaults are in `chain/lib/chain-core.mjs`.

| Key | Default | Effect |
|---|---|---|
| `free_disk_floor_gb` | `15` | Pre-flight refuses to start a chain with less free disk. |
| `exclusive_processes` | `[]` | Process names (matched with `pgrep -x`) pre-flight refuses to start beside; the Host health panel shows them. |
| `contract_extra` | `[]` | Lines appended to the contract of each new chain run. |

Every generation runs with `ENGRAM_CHAIN_RUN` set to its run dir; skills use it to tell an unattended chain from an interactive session.

### Hand notes

engram has no command that writes a note on a chain run. To leave one, append a line to `hand-notes.log` in the run directory (`~/.claude/chain/<repo>/<run>/`): an ISO timestamp with a zone (`Z` or an offset such as `-05:00`), a space, then the text, as in `2026-11-27T14:05:00.000Z reran the migration by hand`. A line with no timestamp, or a timestamp with no zone, is ignored. The admin run page lists each note among the driver lines of the generation that was newest at its time. The team run page shows only run-level notes: one stamped before the run's first generation started shows ahead of the generations, and on a run that never started a generation the notes show in place of "Nothing recorded for this run yet." `driver.log` and `driver.jsonl` are the driver's own and are never read for notes.

Notes typed into `driver.log` before this file existed are moved once with `node chain/tools/move-hand-notes.mjs` (a dry run) and `--apply`; it never overwrites an existing `hand-notes.log`.

## Environment

| Var | Default | Effect |
|---|---|---|
| `ENGRAM_DASHBOARD_ON` | *(empty)* | SSH host `engram dashboard` runs on when `--on` is not given. The dashboard starts on that host in the same directory under `~` and is reached through an SSH tunnel; the remote needs `engram` and `node` on its non-interactive PATH. |
| `ENGRAM_MONITOR_DUMP_BIN` | `~/Applications/Herd.app/Contents/MacOS/monitor-dump` | Herd's `monitor-dump` binary the dashboard's Live sessions panel reads and acts through. |
| `ENGRAM_BROWSER` | platform opener (`open` / `xdg-open` / `start`) | Command `engram dashboard` opens its URL with. A missing or failing opener is non-fatal; the URL is printed. |
