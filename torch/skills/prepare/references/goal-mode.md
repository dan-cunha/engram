# Goal mode — the torch as a `/goal` condition

Read this only when the user's message **this turn** contains the literal word "goal".

`/goal` is a built-in Claude Code command that installs a **session-scoped Stop hook**: the argument becomes a condition a checker model re-evaluates every time Claude tries to stop, blocking the stop until it holds, then auto-clearing. So a goal-mode torch does not describe the next session — it *drives* it. The CLI hard-rejects an argument over 4000 chars, which the torch cap's default already keeps you under.

Emit it as a `/goal` command, condition first:

````
/goal Done when: <verifiable end state>

Next  <single imperative next action>
Where <repo@branch · PR/ticket · test cmd · key paths>
Traps [id·N] <line>
````

The checker reads the **whole argument**, so the condition has to be unmistakably the first thing and everything under it has to read as support:

- Anchor literally on `Done when:`. That token is the checker's handle.
- Predicates are **checkable against the repo/world at stop time** — a command that passes, a file that exists, a PR that is open, a ticket in a state. Join with `and`, at most three. `tests/auth pass and git status is clean` is a condition; `the auth module is better` is not.
- **No process verbs** — `investigate`, `look into`, `refactor`, `clean up`. They describe activity, not an end state, so the checker can never say yes and the hook never releases.
- **Never ask the user anything.** `/goal`'s own injected prompt tells Claude not to pause and ask — a condition that depends on an answer deadlocks.
- Drop the `#` H1 and the `##` prefixes; bare labels only. The H1 is replaced by the condition.
- `State` is off by default anyway, and the condition says where *done* is — add one only when it carries a derive-via-X the condition doesn't. `Plan` survives verbatim when a plan file drives the work.

Goal mode applies to **every** torch emitted this turn, parent and forks alike.

**Goal mode emits unfenced.** `/copy` takes the raw response, so a fence would ride along into the paste and the leading ``` would keep `/goal` from being read as a command. A markdown torch is unharmed by stray backticks in a prompt; a `/goal` line is not — so print it bare.

A goal-mode torch stashes with its `/goal` line intact, but `"${CLAUDE_PLUGIN_ROOT}/bin/torch" resume` *prints* a stash into context — it does not run it. The condition still reads as the directive; paste that line into the prompt to actually arm the Stop hook.
