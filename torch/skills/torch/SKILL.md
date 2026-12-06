---
name: torch
description: Shortcut for torch:prepare with the Next already decided: turns the `Next:` line of your last message into the torch's `## Next`. Use only when the user asks for a torch this turn ("torch", "torch it", /torch:torch), says go on a `Next 🔦` line (Lane's convention, if the Lane plugin is installed), or the chain plugin's Next auto-fire hook asks for it, if that plugin is installed (auto-fire is off until the user says "auto torch"; it asks nothing while unarmed, unless autofire.torch_requires_arm is false).
argument-hint: "[goal] [stash] [next action override]"
---

# /torch:torch

A torch whose `## Next` is the `Next:` line you already gave the user. No deliberation over what comes next, no question. If the chain plugin is installed, its Next auto-fire hook's request to run this skill is a valid trigger, same as the user's. The hook asks while auto-torch is armed, which the user does by saying "auto torch"; while it is unarmed, it asks only when `autofire.torch_requires_arm` is `false`.

## 1. Pick the Next

Strip the words `goal` and `stash` out of `$ARGUMENTS` first — they are mode switches (step 3), never part of the Next.

- **Text left over** → it is the Next, verbatim.
- **Nothing left** → the `Next:` line of your most recent message that has one (when the Next auto-fire hook asked, its reason repeats that line after a newline). If no message this session has one, say so in one line and stop.

`Next (torch):` is a `Next:` line too — take only the action after the label.

## 2. Make it a directive

The next session executes `## Next` on its first turn without re-asking, so it names the action, not a request to the user:

- `say yes and I'll push main to origin` → `Push main to origin.`
- `tell me who to add as reviewers` → stays as is when the action needs the user's input; the next session asks it as its one question. In goal mode this deadlocks the `/goal` checker, so say in one line that the Next needs the user's input and stop.
- `run /my-plugin:work-card PROJ-123` → unchanged.

Keep its nouns, ids, and paths exactly. Do not widen or narrow the scope.

## 3. Prepare

Load `torch:prepare` with the Skill tool and follow it end to end — draft, Where, traps, cap, inline emit, torch last — with the step-2 line as `## Next`. Write only the goal line and traps yourself.

- **`goal` was in the arguments** → that is the user's literal "goal" this turn: prepare's goal mode fires without asking. Emit the `/goal` torch from `references/goal-mode.md`, with a `Done when:` condition that the step-2 Next reaches.
- **`stash` was in the arguments** → that is the user's literal "stash" this turn: run prepare's stash step.

## 4. Pend

Right before the fenced torch block, in one Bash call, pend exactly the primary torch (never a fork meant for a parallel session) on stdin, with the recap in a quoted heredoc so backticks, `$`, and `"` stay literal:

```
"${CLAUDE_PLUGIN_ROOT}/bin/torch" torch --pend --auto --recap "$(cat <<'RECAP'
<recap>
RECAP
)" <<'TORCH'
<torch>
TORCH
```

`<recap>` is 1-3 plain sentences on what this session did and where it stopped. The SessionStart handoff hook shows it to the user, never the next session. The torch then crosses `/clear` by itself; in Wave the Stop hook types `/clear` and `go`.

- The one-line confirm before the block says the torch is carried across `/clear`, so don't paste it.
- If the command prints that there is no terminal pane id, the confirm says instead to paste the torch after `/clear`.
- Goal mode doesn't pend: the user pastes the `/goal` torch.
