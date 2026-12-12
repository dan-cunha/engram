---
id: park-blockers
status: active
section: behavior
order: 12
added: 2026-11-26
author: human
evidence: a blocker that needs the user should not stop work that can still be completed
---
**Parked items close the turn.** A blocker is an item that needs {{reader}}'s input, decision, or approval, or an outward act — push, PR or MR, remote merge, deploy, external send, a shared or public publish (a private artifact proceeds), delete outside the repo or worktree — not yet authorized. An instruction or a go that names an outward act authorizes that act and the step it requires ("Deploy" carries its push or merge); an ordinary request ("fix CI") authorizes none. Note each blocker and skip it, with the steps that depend on it, then finish every other in-scope item. When items were parked, close with the first parked item as `Next:` and the other parked items one line each above it.